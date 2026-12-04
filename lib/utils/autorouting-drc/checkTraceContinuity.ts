import {
  circlePolygon,
  copperPolygonsTouch,
  getPcbElementBounds,
  getPlatedHolePolygon,
  getPourPolygon,
  getPrimaryId,
  getSmtPadPolygon,
  getTraceSegmentPolygon,
} from "@tscircuit/circuit-json-util"
import {
  type Point,
  doesLineIntersectLine,
  isPointInsidePolygon,
  pointToSegmentDistance,
} from "@tscircuit/math-utils"
import { all_layers } from "circuit-json"
import type {
  AnyCircuitElement,
  PcbPlatedHole,
  PcbPort,
  PcbSmtPad,
  PcbTrace,
} from "circuit-json"
import {
  ConnectivityMap,
  getFullConnectivityMapFromCircuitJson,
} from "circuit-json-to-connectivity-map"
import {
  getDrcReadablePortName,
  getDrcReadableTraceName,
} from "./drcReadableNames"
import type { Obstacle } from "lib/types"
import RBush from "rbush"

export type CheckTraceContinuityOptions = {
  copperPourObstacles?: ReadonlyArray<Obstacle>
  srjConnectivityMap?: ConnectivityMap
}

type Pad = PcbSmtPad | PcbPlatedHole
type RoutePoint = PcbTrace["route"][number]
type PadMap = Map<string, Pad[]>
type Wire = Extract<RoutePoint, { route_type: "wire" }>
type WireSegment = { trace: PcbTrace; start: Wire; end: Wire }
type ViaContact = Point & {
  id: string
  layers: string[]
  radius?: number
  ownerTraceId?: string
}

const wireSegmentsTouch = (
  first: WireSegment,
  second: WireSegment,
): boolean => {
  const minX = Math.min(first.start.x, first.end.x)
  const minY = Math.min(first.start.y, first.end.y)
  const maxX = Math.max(first.start.x, first.end.x)
  const maxY = Math.max(first.start.y, first.end.y)
  const lineThickness = (first.start.width + second.start.width) / 2
  const expansion = Math.max(0, lineThickness) + 1e-9
  // Preserve the connectivity predicate's bounds guard for very short segments.
  if (
    Number.isFinite(minX) &&
    Number.isFinite(minY) &&
    Number.isFinite(maxX) &&
    Number.isFinite(maxY) &&
    Number.isFinite(second.start.x) &&
    Number.isFinite(second.start.y) &&
    Number.isFinite(second.end.x) &&
    Number.isFinite(second.end.y) &&
    Number.isFinite(lineThickness) &&
    (Math.min(second.start.x, second.end.x) > maxX + expansion ||
      Math.max(second.start.x, second.end.x) < minX - expansion ||
      Math.min(second.start.y, second.end.y) > maxY + expansion ||
      Math.max(second.start.y, second.end.y) < minY - expansion)
  )
    return false
  return doesLineIntersectLine(
    [first.start, first.end],
    [second.start, second.end],
    { lineThickness },
  )
}

/** Pad shapes produced by convertToCircuitJson, including their boundaries. */
const pointIsInPad = (point: Point, pad: Pad): boolean => {
  if (pad.shape === "circle") {
    const radius =
      pad.type === "pcb_smtpad" ? pad.radius : pad.outer_diameter / 2
    return Math.hypot(point.x - pad.x, point.y - pad.y) <= radius + 1e-9
  }
  if (pad.type === "pcb_smtpad" && pad.shape === "rect") {
    return (
      Math.abs(point.x - pad.x) <= pad.width / 2 + 1e-9 &&
      Math.abs(point.y - pad.y) <= pad.height / 2 + 1e-9
    )
  }
  let width: number
  let height: number
  let rotation: number
  if (pad.type === "pcb_smtpad" && pad.shape === "rotated_rect") {
    width = pad.width
    height = pad.height
    rotation = pad.ccw_rotation ?? 0
  } else if ("rect_pad_width" in pad && "rect_pad_height" in pad) {
    width = pad.rect_pad_width
    height = pad.rect_pad_height
    rotation =
      "rect_ccw_rotation" in pad && typeof pad.rect_ccw_rotation === "number"
        ? pad.rect_ccw_rotation
        : 0
  } else {
    throw new Error(
      `Unsupported autorouting continuity pad shape: ${pad.shape}`,
    )
  }
  const angle = (rotation * Math.PI) / 180
  const polygon = [
    { x: -width / 2, y: -height / 2 },
    { x: width / 2, y: -height / 2 },
    { x: width / 2, y: height / 2 },
    { x: -width / 2, y: height / 2 },
  ].map(({ x, y }) => ({
    x: pad.x + x * Math.cos(angle) - y * Math.sin(angle),
    y: pad.y + x * Math.sin(angle) + y * Math.cos(angle),
  }))
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index]!
    const end = polygon[(index + 1) % polygon.length]!
    const dx = end.x - start.x
    const dy = end.y - start.y
    const cross = (point.y - start.y) * dx - (point.x - start.x) * dy
    const dot = (point.x - start.x) * dx + (point.y - start.y) * dy
    if (
      Math.abs(cross) <= 1e-9 &&
      dot >= -1e-9 &&
      dot <= dx * dx + dy * dy + 1e-9
    ) {
      return true
    }
  }
  return isPointInsidePolygon(point, polygon)
}

const routePointReferencesPort = (
  point: RoutePoint,
  portId: string,
): boolean => {
  if (point.route_type !== "wire") return false
  return point.start_pcb_port_id === portId || point.end_pcb_port_id === portId
}

const routePointTouchesPad = (point: RoutePoint, pad: Pad): boolean => {
  if (point.route_type !== "wire") return false
  const onPadLayer =
    pad.type === "pcb_smtpad"
      ? pad.layer === point.layer
      : pad.layers.includes(point.layer)
  return onPadLayer && pointIsInPad(point, pad)
}

const getPadSearchBounds = (
  pad: Pad,
): ReturnType<typeof getPcbElementBounds> => {
  // The polygon contact test uses a tolerance along rotated pad edges.
  if (pad.shape !== "circle" && pad.shape !== "rect") return null
  const bounds = getPcbElementBounds(pad)
  if (!bounds || !Object.values(bounds).every(Number.isFinite)) return null
  return {
    minX: bounds.minX - 1e-9,
    minY: bounds.minY - 1e-9,
    maxX: bounds.maxX + 1e-9,
    maxY: bounds.maxY + 1e-9,
  }
}

const getTouchedPortsByTrace = (
  traces: PcbTrace[],
  padsByPort: PadMap,
): Map<string, Set<string>> => {
  const touchedPortsByTrace = new Map<string, Set<string>>()
  const traceEndpoints = traces.map((trace) => {
    const points = [trace.route[0], trace.route.at(-1)]
    const touchedPorts = new Set<string>()
    touchedPortsByTrace.set(trace.pcb_trace_id, touchedPorts)
    return { points, touchedPorts }
  })
  if (traceEndpoints.length === 0 || padsByPort.size === 0) {
    return touchedPortsByTrace
  }
  const indexedEndpoints = traceEndpoints.flatMap(({ points, touchedPorts }) =>
    points.flatMap((point) => {
      if (
        point?.route_type !== "wire" ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y)
      ) {
        return []
      }
      return [
        {
          point,
          touchedPorts,
          minX: point.x,
          maxX: point.x,
          minY: point.y,
          maxY: point.y,
        },
      ]
    }),
  )
  const endpointIndex = new RBush<(typeof indexedEndpoints)[number]>().load(
    indexedEndpoints,
  )
  for (const [portId, portPads] of padsByPort) {
    const boundedPads = portPads.map((pad) => ({
      pad,
      bounds: getPadSearchBounds(pad),
    }))
    if (boundedPads.some(({ bounds }) => bounds === null)) {
      for (const { points, touchedPorts } of traceEndpoints) {
        if (
          points.some(
            (point) =>
              point && portPads.some((pad) => routePointTouchesPad(point, pad)),
          )
        ) {
          touchedPorts.add(portId)
        }
      }
      continue
    }
    for (const { pad, bounds } of boundedPads) {
      for (const { point, touchedPorts } of endpointIndex.search(bounds!)) {
        if (routePointTouchesPad(point, pad)) touchedPorts.add(portId)
      }
    }
  }
  return touchedPortsByTrace
}

const viaTouchesPad = (via: ViaContact, pad: Pad): boolean => {
  if (via.radius === undefined) return pointIsInPad(via, pad)
  if (pad.shape === "circle") {
    const radius =
      pad.type === "pcb_smtpad" ? pad.radius : pad.outer_diameter / 2
    return (
      Math.hypot(via.x - pad.x, via.y - pad.y) <= radius + via.radius + 1e-9
    )
  }
  const width =
    "rect_pad_width" in pad
      ? pad.rect_pad_width
      : "width" in pad
        ? pad.width
        : undefined
  const height =
    "rect_pad_height" in pad
      ? pad.rect_pad_height
      : "height" in pad
        ? pad.height
        : undefined
  if (
    width === undefined ||
    height === undefined ||
    !("x" in pad) ||
    !("y" in pad)
  ) {
    throw new Error(
      `Unsupported autorouting continuity pad shape: ${pad.shape}`,
    )
  }
  const rotation =
    "rect_ccw_rotation" in pad
      ? (pad.rect_ccw_rotation ?? 0)
      : "ccw_rotation" in pad
        ? (pad.ccw_rotation ?? 0)
        : 0
  const radians = (rotation * Math.PI) / 180
  const dx = via.x - pad.x
  const dy = via.y - pad.y
  const x = dx * Math.cos(radians) + dy * Math.sin(radians)
  const y = -dx * Math.sin(radians) + dy * Math.cos(radians)
  const gap = Math.hypot(
    Math.max(Math.abs(x) - width / 2, 0),
    Math.max(Math.abs(y) - height / 2, 0),
  )
  return gap <= via.radius + 1e-9
}

const getEndpointCopperWidth = (
  trace: PcbTrace,
  endpoint: "start" | "end",
): number | undefined => {
  if (trace.route_thickness_mode === "interpolated") return undefined
  let index = endpoint === "start" ? 0 : trace.route.length - 2
  const direction = endpoint === "start" ? 1 : -1
  while (index >= 0 && index < trace.route.length - 1) {
    const start = trace.route[index]!
    const end = trace.route[index + 1]!
    if (
      start.route_type !== "wire" ||
      end.route_type !== "wire" ||
      start.layer !== end.layer
    )
      return undefined
    if (Math.hypot(start.x - end.x, start.y - end.y) > 1e-9) return start.width
    index += direction
  }
  return undefined
}

const getMissingConnectionCenter = (
  first: RoutePoint,
  last: RoutePoint,
  port: PcbPort,
  expectedPorts: PcbPort[],
  padsByPort: PadMap,
): Point => {
  const endpoints = [first, last]
  for (const endpoint of endpoints) {
    if (
      endpoint.route_type === "wire" &&
      routePointReferencesPort(endpoint, port.pcb_port_id)
    ) {
      return { x: endpoint.x, y: endpoint.y }
    }
  }
  for (let index = 0; index < endpoints.length; index++) {
    const endpoint = endpoints[index]!
    const other = endpoints[1 - index]!
    if (endpoint.route_type !== "wire" || other.route_type !== "wire") continue
    if (
      expectedPorts.some(
        (expectedPort) =>
          expectedPort.pcb_port_id !== port.pcb_port_id &&
          padsByPort
            .get(expectedPort.pcb_port_id)
            ?.some((pad) => routePointTouchesPad(endpoint, pad)),
      )
    ) {
      return { x: other.x, y: other.y }
    }
  }
  if (first.route_type === "wire" && last.route_type === "wire") {
    const nearest =
      Math.hypot(first.x - port.x, first.y - port.y) <=
      Math.hypot(last.x - port.x, last.y - port.y)
        ? first
        : last
    return { x: nearest.x, y: nearest.y }
  }
  for (const endpoint of endpoints) {
    if (endpoint.route_type === "wire") return { x: endpoint.x, y: endpoint.y }
  }
  const centers = endpoints.map(
    (point): Point =>
      point.route_type === "through_pad"
        ? {
            x: (point.start.x + point.end.x) / 2,
            y: (point.start.y + point.end.y) / 2,
          }
        : { x: point.x, y: point.y },
  )
  return {
    x: (centers[0]!.x + centers[1]!.x) / 2,
    y: (centers[0]!.y + centers[1]!.y) / 2,
  }
}

const getSrjCopperPourPolygon = (
  obstacle: Obstacle,
): ReturnType<typeof circlePolygon> => {
  if (obstacle.shape === "circle") {
    return circlePolygon(obstacle.center, obstacle.width / 2)
  }
  const rotation = obstacle.ccwRotationDegrees
  if (
    typeof rotation === "number" &&
    Number.isFinite(rotation) &&
    rotation !== 0
  ) {
    return getSmtPadPolygon({
      type: "pcb_smtpad",
      pcb_smtpad_id: "",
      layer: "top",
      shape: "rotated_rect",
      x: obstacle.center.x,
      y: obstacle.center.y,
      width: obstacle.width,
      height: obstacle.height,
      ccw_rotation: rotation,
    })
  }
  return getSmtPadPolygon({
    type: "pcb_smtpad",
    pcb_smtpad_id: "",
    layer: "top",
    shape: "rect",
    x: obstacle.center.x,
    y: obstacle.center.y,
    width: obstacle.width,
    height: obstacle.height,
  })
}

const getPourConnectivityNetIds = (
  obstacle: Obstacle,
  fullConnectivity: ConnectivityMap,
  srjConnectivityMap?: ConnectivityMap,
): Set<string> => {
  const netIds = new Set<string>()
  const addNetForAlias = (alias: string): void => {
    const netId = fullConnectivity.getNetConnectedToId(alias)
    if (netId) netIds.add(netId)
  }
  for (const connectedId of obstacle.connectedTo) {
    addNetForAlias(connectedId)
    if (!srjConnectivityMap) continue
    const srjNetId =
      srjConnectivityMap.getNetConnectedToId(connectedId) ??
      (srjConnectivityMap.netMap[connectedId] ? connectedId : undefined)
    if (!srjNetId) continue
    for (const alias of srjConnectivityMap.netMap[srjNetId] ?? []) {
      addNetForAlias(alias)
    }
  }
  return netIds
}

/** Validates routed endpoints and via alignment without invoking board-wide checks. */
export const checkTraceContinuity = (
  circuitJson: AnyCircuitElement[],
  options: CheckTraceContinuityOptions = {},
): Record<string, unknown>[] => {
  const errors: Record<string, unknown>[] = []
  const ports = circuitJson.filter((element) => element.type === "pcb_port")
  const traces = circuitJson.filter((element) => element.type === "pcb_trace")
  const sourceTraces = circuitJson.filter(
    (element) => element.type === "source_trace",
  )
  const sourceTraceById = new Map(
    sourceTraces.map((trace) => [trace.source_trace_id, trace]),
  )
  const sourceTraceIdsBySourcePort = new Map<string, string[]>()
  for (const trace of sourceTraceById.values()) {
    for (const portId of new Set(trace.connected_source_port_ids)) {
      const traceIds = sourceTraceIdsBySourcePort.get(portId)
      if (traceIds) traceIds.push(trace.source_trace_id)
      else sourceTraceIdsBySourcePort.set(portId, [trace.source_trace_id])
    }
  }
  const expectedPortsBySourceTrace = new Map<string, PcbPort[]>()
  for (const port of ports) {
    const traceIds = sourceTraceIdsBySourcePort.get(port.source_port_id)
    if (!traceIds) continue
    for (const traceId of traceIds) {
      const expectedPorts = expectedPortsBySourceTrace.get(traceId)
      if (expectedPorts) expectedPorts.push(port)
      else expectedPortsBySourceTrace.set(traceId, [port])
    }
  }
  const padsByPort: PadMap = new Map()
  const pads = [
    ...circuitJson.filter((element) => element.type === "pcb_smtpad"),
    ...circuitJson.filter((element) => element.type === "pcb_plated_hole"),
  ]
  for (const pad of pads) {
    if (!pad.pcb_port_id) continue
    const portPads = padsByPort.get(pad.pcb_port_id)
    if (portPads) portPads.push(pad)
    else padsByPort.set(pad.pcb_port_id, [pad])
  }
  const board = circuitJson.find((element) => element.type === "pcb_board")
  const stack: string[] = [
    "top",
    ...all_layers
      .filter((layer) => layer.startsWith("inner"))
      .slice(0, board ? Math.max(0, board.num_layers - 2) : undefined),
    ...(board?.num_layers === 1 ? [] : ["bottom"]),
  ]
  const fullConnectivity = getFullConnectivityMapFromCircuitJson(circuitJson)
  const emittedVias = circuitJson.filter(
    (element) => element.type === "pcb_via",
  )
  const viaContacts: ViaContact[] = emittedVias
    .filter(
      (via) => Number.isFinite(via.outer_diameter) && via.outer_diameter > 0,
    )
    .map((via) => ({
      id: via.pcb_via_id,
      x: via.x,
      y: via.y,
      radius: via.outer_diameter / 2,
      layers: via.layers,
      ownerTraceId: via.pcb_trace_id,
    }))
  const portBridges = [...viaContacts]
  const segments: WireSegment[] = []
  for (const trace of traces) {
    for (let index = 0; index < trace.route.length; index++) {
      const point = trace.route[index]!
      const next = trace.route[index + 1]
      if (
        point.route_type === "wire" &&
        next?.route_type === "wire" &&
        point.layer === next.layer
      ) {
        segments.push({ trace, start: point, end: next })
      }
      if (point.route_type !== "via") continue
      const from = stack.indexOf(point.from_layer)
      const to = stack.indexOf(point.to_layer)
      if (from < 0 || to < 0) continue
      const diameter = point.outer_diameter
      if (
        diameter !== undefined &&
        (!Number.isFinite(diameter) || diameter <= 0)
      )
        continue
      const contact: ViaContact = {
        id: trace.pcb_trace_id,
        x: point.x,
        y: point.y,
        radius: diameter === undefined ? undefined : diameter / 2,
        layers: stack.slice(Math.min(from, to), Math.max(from, to) + 1),
        ownerTraceId: trace.pcb_trace_id,
      }
      const matchingVias = emittedVias.filter(
        (via) => Math.hypot(via.x - point.x, via.y - point.y) <= 1e-9,
      )
      if (matchingVias.length === 0) portBridges.push(contact)
      if (
        !matchingVias.some(
          (via) =>
            via.pcb_trace_id === trace.pcb_trace_id ||
            (!via.pcb_trace_id &&
              fullConnectivity.areIdsConnected(
                via.pcb_via_id,
                trace.pcb_trace_id,
              )),
        )
      ) {
        viaContacts.push(contact)
      }
    }
  }
  const portsById = new Map(ports.map((port) => [port.pcb_port_id, port]))
  const canConnectToPort = (point: Wire, port: PcbPort): boolean => {
    const portPads = padsByPort.get(port.pcb_port_id)
    const layers = portPads?.length
      ? [
          ...new Set(
            portPads.flatMap((pad) =>
              pad.type === "pcb_smtpad" ? [pad.layer] : pad.layers,
            ),
          ),
        ]
      : port.layers
    if (layers.includes(point.layer)) return true
    return portBridges.some((via) => {
      if (
        !via.layers.includes(point.layer) ||
        !layers.some((layer) => via.layers.includes(layer))
      )
        return false
      const reach = via.radius === undefined ? 0 : via.radius + point.width / 2
      if (Math.hypot(point.x - via.x, point.y - via.y) > reach + 1e-9)
        return false
      if (!portPads?.length)
        return Math.hypot(port.x - via.x, port.y - via.y) <= 1e-9
      return portPads.some(
        (pad) =>
          (pad.type === "pcb_smtpad" ? [pad.layer] : pad.layers).some((layer) =>
            via.layers.includes(layer),
          ) && viaTouchesPad(via, pad),
      )
    })
  }
  for (const trace of traces) {
    for (const [index, point] of trace.route.entries()) {
      if (point.route_type !== "wire") continue
      for (const portId of new Set([
        point.start_pcb_port_id,
        point.end_pcb_port_id,
      ])) {
        if (!portId) continue
        const port = portsById.get(portId)
        if (!port || canConnectToPort(point, port)) continue
        const portPads = padsByPort.get(portId)
        const padLayers = portPads?.length
          ? [
              ...new Set(
                portPads.flatMap((pad) =>
                  pad.type === "pcb_smtpad" ? [pad.layer] : pad.layers,
                ),
              ),
            ]
          : port.layers
        errors.push({
          type: "pcb_trace_error",
          error_type: "pcb_trace_error",
          pcb_trace_error_id: `missing_layer_connection_${trace.pcb_trace_id}_${index}_${port.pcb_port_id}`,
          pcb_trace_id: trace.pcb_trace_id,
          source_trace_id: trace.source_trace_id ?? `!${trace.pcb_trace_id}`,
          pcb_port_ids: [port.pcb_port_id],
          pcb_component_ids: port.pcb_component_id
            ? [port.pcb_component_id]
            : [],
          center: { x: point.x, y: point.y },
          message: `Trace [${getDrcReadableTraceName(circuitJson, trace.pcb_trace_id)}] on ${point.layer} is missing a via connection to port [${getDrcReadablePortName(circuitJson, port.pcb_port_id)}] on ${padLayers.join(", ")}.`,
        })
      }
    }
  }
  const touchedPortsByTrace = getTouchedPortsByTrace(traces, padsByPort)
  const traceIdsByTouchedPort = new Map<string, string[]>()
  for (const [traceId, portIds] of touchedPortsByTrace) {
    for (const portId of portIds) {
      const traceIds = traceIdsByTouchedPort.get(portId)
      if (traceIds) traceIds.push(traceId)
      else traceIdsByTouchedPort.set(portId, [traceId])
    }
  }
  const padConnectedPortsByTrace = new Map<string, Set<string>>()
  const connectsThroughPads = (traceId: string, portId: string): boolean => {
    const cached = padConnectedPortsByTrace.get(traceId)
    if (cached) return cached.has(portId)
    const pending = [traceId]
    const visited = new Set(pending)
    const connectedPorts = new Set<string>()
    while (pending.length > 0) {
      const current = pending.pop()!
      for (const touchedPortId of touchedPortsByTrace.get(current)!) {
        if (connectedPorts.has(touchedPortId)) continue
        connectedPorts.add(touchedPortId)
        for (const neighbor of traceIdsByTouchedPort.get(touchedPortId)!) {
          if (visited.has(neighbor)) continue
          visited.add(neighbor)
          pending.push(neighbor)
        }
      }
    }
    for (const member of visited) {
      padConnectedPortsByTrace.set(member, connectedPorts)
    }
    return connectedPorts.has(portId)
  }
  const pourTouchedPortsByPourId = new Map<string, Set<string>>()
  let physicalConnectivity: ConnectivityMap | undefined
  const getPhysicalConnectivity = (): ConnectivityMap => {
    if (physicalConnectivity) return physicalConnectivity
    const map = new ConnectivityMap({})
    const connections: string[][] = []
    const indexedSegments = segments.map((segment, order) => ({
      ...segment,
      order,
      minX:
        Math.min(segment.start.x, segment.end.x) -
        segment.start.width / 2 -
        1e-9,
      minY:
        Math.min(segment.start.y, segment.end.y) -
        segment.start.width / 2 -
        1e-9,
      maxX:
        Math.max(segment.start.x, segment.end.x) +
        segment.start.width / 2 +
        1e-9,
      maxY:
        Math.max(segment.start.y, segment.end.y) +
        segment.start.width / 2 +
        1e-9,
    }))
    const segmentIndex = new RBush<(typeof indexedSegments)[number]>().load(
      indexedSegments,
    )
    for (const segment of indexedSegments) {
      for (const candidate of segmentIndex.search(segment)) {
        if (
          candidate.order <= segment.order ||
          candidate.trace.pcb_trace_id === segment.trace.pcb_trace_id ||
          candidate.start.layer !== segment.start.layer
        )
          continue
        if (wireSegmentsTouch(segment, candidate))
          connections.push([
            segment.trace.pcb_trace_id,
            candidate.trace.pcb_trace_id,
          ])
      }
    }
    for (const trace of traces) {
      for (const portId of touchedPortsByTrace.get(trace.pcb_trace_id)!)
        connections.push([trace.pcb_trace_id, portId])
      for (const point of trace.route) {
        if (point.route_type !== "wire") continue
        for (const portId of new Set([
          point.start_pcb_port_id,
          point.end_pcb_port_id,
        ])) {
          if (!portId) continue
          const port = portsById.get(portId)
          if (port && canConnectToPort(point, port))
            connections.push([trace.pcb_trace_id, portId])
        }
      }
    }
    type Conductor = {
      id: string
      netId?: string
      layers: string[]
      geometry:
        | { kind: "polygon"; polygon: ReturnType<typeof circlePolygon> }
        | {
            kind: "segment"
            segment: WireSegment
            polygon?: ReturnType<typeof circlePolygon>
          }
      bridge: boolean
      platedPort: boolean
      minX: number
      minY: number
      maxX: number
      maxY: number
    }
    const conductors: Conductor[] = []
    const addConductor = (
      id: string,
      layers: string[],
      polygon: ReturnType<typeof circlePolygon>,
      bridge: boolean,
      platedPort = false,
      netId?: string,
    ): void => {
      if (polygon.isEmpty()) return
      const scaled = polygon.scale(1e6, 1e6)
      const box = scaled.box
      conductors.push({
        id,
        netId,
        layers,
        geometry: { kind: "polygon", polygon: scaled },
        bridge,
        platedPort,
        minX: box.xmin,
        minY: box.ymin,
        maxX: box.xmax,
        maxY: box.ymax,
      })
    }
    for (const via of viaContacts) {
      if (via.radius === undefined) continue
      const viaNetId = fullConnectivity.getNetConnectedToId(
        via.ownerTraceId ?? via.id,
      )
      addConductor(
        via.id,
        via.layers,
        circlePolygon(via, via.radius),
        true,
        false,
        viaNetId,
      )
      if (via.ownerTraceId) connections.push([via.id, via.ownerTraceId])
    }
    for (const pad of pads) {
      if (pad.type !== "pcb_plated_hole" || !pad.pcb_port_id) continue
      const padNetId =
        fullConnectivity.getNetConnectedToId(pad.pcb_port_id) ??
        fullConnectivity.getNetConnectedToId(pad.pcb_plated_hole_id)
      addConductor(
        pad.pcb_port_id,
        pad.layers,
        getPlatedHolePolygon(pad),
        true,
        true,
        padNetId,
      )
    }
    for (const element of circuitJson) {
      if (element.type !== "pcb_copper_pour") continue
      addConductor(
        element.pcb_copper_pour_id,
        [element.layer],
        getPourPolygon(element),
        true,
      )
    }
    for (const segment of segments) {
      if (
        segment.trace.route_thickness_mode === "interpolated" ||
        (segment.start.x === segment.end.x && segment.start.y === segment.end.y)
      )
        continue
      const segmentNetId = fullConnectivity.getNetConnectedToId(
        segment.trace.pcb_trace_id,
      )
      const radius = segment.start.width / 2
      if (!Number.isFinite(radius) || radius <= 0) {
        addConductor(
          segment.trace.pcb_trace_id,
          [segment.start.layer],
          getTraceSegmentPolygon(
            segment.start,
            segment.end,
            segment.start.width,
          ),
          false,
          false,
          segmentNetId,
        )
        continue
      }
      // Construct copper polygons only for segments near a layer bridge.
      conductors.push({
        id: segment.trace.pcb_trace_id,
        netId: segmentNetId,
        layers: [segment.start.layer],
        geometry: { kind: "segment", segment },
        bridge: false,
        platedPort: false,
        minX: (Math.min(segment.start.x, segment.end.x) - radius) * 1e6 - 0.1,
        minY: (Math.min(segment.start.y, segment.end.y) - radius) * 1e6 - 0.1,
        maxX: (Math.max(segment.start.x, segment.end.x) + radius) * 1e6 + 0.1,
        maxY: (Math.max(segment.start.y, segment.end.y) + radius) * 1e6 + 0.1,
      })
    }
    const getConductorPolygon = (
      conductor: Conductor,
    ): ReturnType<typeof circlePolygon> => {
      const geometry = conductor.geometry
      if (geometry.kind === "polygon") return geometry.polygon
      if (!geometry.polygon) {
        const { start, end } = geometry.segment
        geometry.polygon = getTraceSegmentPolygon(
          start,
          end,
          start.width,
        ).scale(1e6, 1e6)
      }
      return geometry.polygon
    }
    const conductorIndex = new RBush<Conductor>().load(conductors)
    for (const conductor of conductors) {
      if (!conductor.bridge) continue
      for (const candidate of conductorIndex.search({
        minX: conductor.minX - 0.1,
        minY: conductor.minY - 0.1,
        maxX: conductor.maxX + 0.1,
        maxY: conductor.maxY + 0.1,
      })) {
        if (
          candidate.id === conductor.id ||
          (conductor.platedPort && candidate.bridge) ||
          (candidate.platedPort && conductor.bridge) ||
          !candidate.layers.some((layer) => conductor.layers.includes(layer))
        )
          continue
        const polygon = getConductorPolygon(candidate)
        const box = polygon.box
        // Match the original bounds before testing the exact copper contact.
        if (
          polygon.isEmpty() ||
          box.xmax < conductor.minX - 0.1 ||
          box.ymax < conductor.minY - 0.1 ||
          box.xmin > conductor.maxX + 0.1 ||
          box.ymin > conductor.maxY + 0.1
        )
          continue
        if (copperPolygonsTouch(getConductorPolygon(conductor), polygon, 0.1))
          connections.push([conductor.id, candidate.id])
      }
    }
    const srjCopperPours = options.copperPourObstacles ?? []
    const indexedSrjPours: Array<{
      id: string
      layers: string[]
      netIds: Set<string>
      polygon: ReturnType<typeof circlePolygon>
      box: ReturnType<typeof circlePolygon>["box"]
    }> = []
    for (const [pourIndex, pour] of srjCopperPours.entries()) {
      const pourNetIds = getPourConnectivityNetIds(
        pour,
        fullConnectivity,
        options.srjConnectivityMap,
      )
      if (pourNetIds.size === 0) continue
      const pourPolygon = getSrjCopperPourPolygon(pour)
      if (pourPolygon.isEmpty()) continue
      const scaledPour = pourPolygon.scale(1e6, 1e6)
      const pourBox = scaledPour.box
      const pourId = `srj_copper_pour_${pourIndex}`
      indexedSrjPours.push({
        id: pourId,
        layers: pour.layers,
        netIds: pourNetIds,
        polygon: scaledPour,
        box: pourBox,
      })
      const pourTouchedPorts = new Set<string>()
      pourTouchedPortsByPourId.set(pourId, pourTouchedPorts)
      // Un-cutout SRJ plane obstacles bridge only same-net copper on their layers.
      for (const candidate of conductorIndex.search({
        minX: pourBox.xmin - 0.1,
        minY: pourBox.ymin - 0.1,
        maxX: pourBox.xmax + 0.1,
        maxY: pourBox.ymax + 0.1,
      })) {
        if (
          !candidate.netId ||
          !pourNetIds.has(candidate.netId) ||
          !candidate.layers.some((layer) => pour.layers.includes(layer))
        )
          continue
        const polygon = getConductorPolygon(candidate)
        const box = polygon.box
        if (
          polygon.isEmpty() ||
          box.xmax < pourBox.xmin - 0.1 ||
          box.ymax < pourBox.ymin - 0.1 ||
          box.xmin > pourBox.xmax + 0.1 ||
          box.ymin > pourBox.ymax + 0.1
        )
          continue
        if (!copperPolygonsTouch(scaledPour, polygon, 0.1)) continue
        if (candidate.platedPort) {
          pourTouchedPorts.add(candidate.id)
          for (const traceId of traceIdsByTouchedPort.get(candidate.id) ?? []) {
            connections.push([pourId, traceId])
          }
        } else {
          connections.push([pourId, candidate.id])
        }
      }
      for (const via of viaContacts) {
        if (via.radius !== undefined) continue
        const viaNetId = fullConnectivity.getNetConnectedToId(
          via.ownerTraceId ?? via.id,
        )
        if (
          !viaNetId ||
          !pourNetIds.has(viaNetId) ||
          !via.layers.some((layer) => pour.layers.includes(layer))
        )
          continue
        const viaPointPolygon = circlePolygon(via, 1e-6).scale(1e6, 1e6)
        if (copperPolygonsTouch(scaledPour, viaPointPolygon, 0.1)) {
          connections.push([pourId, via.ownerTraceId ?? via.id])
        }
      }
      for (const pad of pads) {
        if (
          pad.type !== "pcb_smtpad" ||
          !pad.pcb_port_id ||
          !pour.layers.includes(pad.layer)
        )
          continue
        const padNetId =
          fullConnectivity.getNetConnectedToId(pad.pcb_port_id) ??
          fullConnectivity.getNetConnectedToId(pad.pcb_smtpad_id)
        if (!padNetId || !pourNetIds.has(padNetId)) continue
        const padPolygon = getSmtPadPolygon(pad).scale(1e6, 1e6)
        const box = padPolygon.box
        if (
          padPolygon.isEmpty() ||
          box.xmax < pourBox.xmin - 0.1 ||
          box.ymax < pourBox.ymin - 0.1 ||
          box.xmin > pourBox.xmax + 0.1 ||
          box.ymin > pourBox.ymax + 0.1
        )
          continue
        if (!copperPolygonsTouch(scaledPour, padPolygon, 0.1)) continue
        pourTouchedPorts.add(pad.pcb_port_id)
        for (const traceId of traceIdsByTouchedPort.get(pad.pcb_port_id) ??
          []) {
          connections.push([pourId, traceId])
        }
      }
    }
    for (let leftIndex = 0; leftIndex < indexedSrjPours.length; leftIndex++) {
      const left = indexedSrjPours[leftIndex]!
      for (
        let rightIndex = leftIndex + 1;
        rightIndex < indexedSrjPours.length;
        rightIndex++
      ) {
        const right = indexedSrjPours[rightIndex]!
        if (
          right.box.xmax < left.box.xmin - 0.1 ||
          right.box.ymax < left.box.ymin - 0.1 ||
          right.box.xmin > left.box.xmax + 0.1 ||
          right.box.ymin > left.box.ymax + 0.1
        )
          continue
        if (!left.layers.some((layer) => right.layers.includes(layer))) continue
        const sharesNet = [...left.netIds].some((netId) =>
          right.netIds.has(netId),
        )
        if (!sharesNet) continue
        if (copperPolygonsTouch(left.polygon, right.polygon, 0.1)) {
          connections.push([left.id, right.id])
        }
      }
    }
    map.addConnections(connections)
    physicalConnectivity = map
    return map
  }
  const endpointTouchesCopper = (
    trace: PcbTrace,
    endpoint: "start" | "end",
  ): boolean => {
    const point = endpoint === "start" ? trace.route[0] : trace.route.at(-1)
    const width = getEndpointCopperWidth(trace, endpoint)
    if (point?.route_type !== "wire" || width === undefined) return false
    const net = fullConnectivity.getNetConnectedToId(trace.pcb_trace_id)
    if (!net) return false
    const netSegments = segments.filter(
      (segment) =>
        segment.trace.route_thickness_mode !== "interpolated" &&
        fullConnectivity.getNetConnectedToId(segment.trace.pcb_trace_id) ===
          net &&
        Math.hypot(
          segment.start.x - segment.end.x,
          segment.start.y - segment.end.y,
        ) > 1e-9,
    )
    if (
      netSegments.some(
        (segment) =>
          segment.trace.pcb_trace_id !== trace.pcb_trace_id &&
          segment.start.layer === point.layer &&
          pointToSegmentDistance(point, segment.start, segment.end) <=
            (width + segment.start.width) / 2 + 1e-9,
      )
    )
      return true
    if (!Number.isFinite(width) || width <= 0) return false
    return viaContacts.some((via) => {
      if (
        via.ownerTraceId === trace.pcb_trace_id ||
        !via.layers.includes(point.layer) ||
        fullConnectivity.getNetConnectedToId(via.id) !== net
      )
        return false
      const viaReach = via.radius === undefined ? 0 : via.radius + width / 2
      if (Math.hypot(point.x - via.x, point.y - via.y) > viaReach + 1e-9)
        return false
      if (
        pads.some(
          (pad) =>
            fullConnectivity.getNetConnectedToId(getPrimaryId(pad)!) === net &&
            (pad.type === "pcb_smtpad" ? [pad.layer] : pad.layers).some(
              (layer) => via.layers.includes(layer),
            ) &&
            viaTouchesPad(via, pad),
        )
      )
        return true
      return netSegments.some(
        (segment) =>
          segment.trace.pcb_trace_id !== trace.pcb_trace_id &&
          via.layers.includes(segment.start.layer) &&
          Number.isFinite(segment.start.width) &&
          segment.start.width > 0 &&
          pointToSegmentDistance(via, segment.start, segment.end) <=
            (via.radius === undefined
              ? 0
              : via.radius + segment.start.width / 2) +
              1e-9,
      )
    })
  }
  const checkedSourceTraceIds = new Set<string>()
  for (const trace of traces) {
    if (trace.route.length === 0) continue
    const first = trace.route[0]!
    const last = trace.route.at(-1)!
    const sourceTrace = sourceTraceById.get(trace.source_trace_id!)
    const expectedPorts = sourceTrace
      ? (expectedPortsBySourceTrace.get(sourceTrace.source_trace_id) ?? [])
      : []
    let traceName: string | undefined
    const sourceTraceId =
      sourceTrace?.source_trace_id ||
      trace.source_trace_id ||
      `!${trace.pcb_trace_id}`
    const commonError = {
      type: "pcb_trace_error",
      error_type: "pcb_trace_error",
      source_trace_id: sourceTraceId,
      pcb_trace_id: trace.pcb_trace_id,
      pcb_component_ids: [],
    }
    for (let index = 1; index < trace.route.length - 1; index++) {
      const previous = trace.route[index - 1]!
      const current = trace.route[index]!
      const next = trace.route[index + 1]!
      if (
        current.route_type !== "via" ||
        previous.route_type !== "wire" ||
        next.route_type !== "wire"
      )
        continue
      const from = stack.indexOf(current.from_layer)
      const to = stack.indexOf(current.to_layer)
      const emitted = emittedVias.filter(
        (via) =>
          via.pcb_trace_id === trace.pcb_trace_id &&
          Math.abs(via.x - current.x) < 0.01 &&
          Math.abs(via.y - current.y) < 0.01,
      )
      const spans =
        emitted.length > 0
          ? emitted.map((via) => via.layers)
          : [stack.slice(Math.min(from, to), Math.max(from, to) + 1)]
      const incomingAtVia =
        Math.abs(previous.x - current.x) < 0.01 &&
        Math.abs(previous.y - current.y) < 0.01
      const outgoingAtVia =
        Math.abs(next.x - current.x) < 0.01 &&
        Math.abs(next.y - current.y) < 0.01
      if (
        from >= 0 &&
        to >= 0 &&
        stack.includes(previous.layer) &&
        stack.includes(next.layer) &&
        spans.some(
          (layers) =>
            layers.includes(previous.layer) && layers.includes(next.layer),
        ) &&
        (incomingAtVia || previous.layer === current.from_layer) &&
        (outgoingAtVia || next.layer === current.to_layer)
      )
        continue
      traceName ??= getDrcReadableTraceName(circuitJson, trace.pcb_trace_id)
      errors.push({
        ...commonError,
        message: `Via in trace [${traceName}] does not connect its adjacent wire layers at position {x: ${current.x}, y: ${current.y}}.`,
        pcb_trace_error_id: `misaligned_via_${trace.pcb_trace_id}_${index}`,
        pcb_port_ids: [],
      })
    }
    if (sourceTrace && expectedPorts.length > 0) {
      if (checkedSourceTraceIds.has(sourceTrace.source_trace_id)) continue
      checkedSourceTraceIds.add(sourceTrace.source_trace_id)
    }
    for (const port of expectedPorts) {
      const portPads = padsByPort.get(port.pcb_port_id)
      if (!portPads?.length) continue
      if (
        [first, last].some((point) =>
          portPads.some((pad) => routePointTouchesPad(point, pad)),
        )
      )
        continue
      if (connectsThroughPads(trace.pcb_trace_id, port.pcb_port_id)) continue
      const physical = getPhysicalConnectivity()
      const physicalNet = physical.getNetConnectedToId(trace.pcb_trace_id)
      const connectedBySibling =
        physicalNet !== undefined &&
        physical
          .getIdsConnectedToNet(physicalNet)
          .some(
            (conductorId) =>
              touchedPortsByTrace.get(conductorId)?.has(port.pcb_port_id) ||
              pourTouchedPortsByPourId.get(conductorId)?.has(port.pcb_port_id),
          )
      if (connectedBySibling) continue
      const portName = getDrcReadablePortName(circuitJson, port.pcb_port_id)
      traceName ??= getDrcReadableTraceName(circuitJson, trace.pcb_trace_id)
      errors.push({
        ...commonError,
        message: `Trace [${traceName}] is missing a connection to ${portPads[0]!.type === "pcb_smtpad" ? "SMD pad" : "through-hole pad"} ${portName}`,
        pcb_trace_error_id: `missing_connection_${trace.pcb_trace_id}_${port.pcb_port_id}`,
        center: getMissingConnectionCenter(
          first,
          last,
          port,
          expectedPorts,
          padsByPort,
        ),
        pcb_port_ids: [port.pcb_port_id],
      })
    }
    if (expectedPorts.length > 0) continue
    const firstConnected =
      [...padsByPort.values()].some((portPads) =>
        portPads.some((pad) => routePointTouchesPad(first, pad)),
      ) || endpointTouchesCopper(trace, "start")
    const sameEndpoints =
      first.route_type === "wire" &&
      last.route_type === "wire" &&
      first.layer === last.layer &&
      Math.hypot(first.x - last.x, first.y - last.y) <= 1e-9
    for (const [index, endpoint] of [first, last].entries()) {
      if (endpoint.route_type !== "wire") continue
      if (index === 1 && sameEndpoints && !firstConnected) continue
      if (
        [...padsByPort.values()].some((portPads) =>
          portPads.some((pad) => routePointTouchesPad(endpoint, pad)),
        ) ||
        endpointTouchesCopper(trace, index === 0 ? "start" : "end")
      )
        continue
      traceName ??= getDrcReadableTraceName(circuitJson, trace.pcb_trace_id)
      errors.push({
        ...commonError,
        message: `Trace [${traceName}] has disconnected endpoint at (${endpoint.x.toFixed(2)}, ${endpoint.y.toFixed(2)})`,
        pcb_trace_error_id: `disconnected_endpoint_${trace.pcb_trace_id}_${index === 0 ? "start" : "end"}`,
        center: { x: endpoint.x, y: endpoint.y },
        pcb_port_ids: [],
      })
    }
  }
  return errors
}
