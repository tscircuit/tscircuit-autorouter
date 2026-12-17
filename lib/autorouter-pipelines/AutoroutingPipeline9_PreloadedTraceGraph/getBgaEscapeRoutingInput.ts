import {
  BgaEscapeRoutingSolver,
  cellsPerBallPitch,
  type BgaEscapeRoutingSolverInput,
  type BgaTrace,
  hasLocalThroughViaEscapes,
} from "@tscircuit/bga-escape-routing-solver"
import { BgaGrid } from "lib/solvers/BgaTopologyGeneratorSolver/bga-grid"
import type { DetectedComponent } from "lib/solvers/ComponentDetectionSolver/ComponentDetectionSolver"
import { getBgaLikeObstacleSubset } from "lib/solvers/ComponentDetectionSolver/detectors/bga/BgaComponentDetector"
import type { SimpleRouteConnection, SimpleRouteJson } from "lib/types"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { getInitiallyConnectedMapFromSimpleRouteJson } from "lib/utils/get-initially-connected-map-from-simple-route-json"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { getBgaSignalLayers } from "./getBgaSignalLayers"

export type BgaEscapeBoard = {
  inputSrj: SimpleRouteJson
  pointPairs?: SimpleRouteConnection[]
  components?: DetectedComponent[]
}

function hasSurfacePadConnections(srj: SimpleRouteJson): boolean {
  return (
    srj.connections.length > 0 &&
    srj.connections.every(
      (connection) =>
        !connection.isOffBoard &&
        !connection.externallyConnectedPointIds?.length &&
        connection.pointsToConnect.length >= 2 &&
        connection.pointsToConnect.every(
          (point) =>
            point.pcb_port_id &&
            (point.layer === "top" || point.layer === "bottom") &&
            !point.terminalVia,
        ),
    )
  )
}

/** This strategy searches rectangular boards for uncoupled signals with fixed copper. */
function supportsBgaEscapeRouting(
  srj: SimpleRouteJson,
): srj is SimpleRouteJson & { traces: BgaTrace[] } {
  const traces = srj.traces
  if (!traces?.length) return false
  return (
    srj.layerCount >= 3 &&
    !srj.outline?.length &&
    !srj.allowBlindAndBuriedVias &&
    !srj.buses?.length &&
    !srj.differentialPairs?.length &&
    !srj.jumpers?.length &&
    traces.every(
      (trace) =>
        trace.isFixed &&
        trace.route.every(
          (point) => point.route_type === "wire" || point.route_type === "via",
        ),
    ) &&
    srj.obstacles.every(
      (obstacle) =>
        !obstacle.isCopperPour &&
        !obstacle.isNonPlatedHole &&
        !obstacle.isFanoutSourceKeepout,
    ) &&
    hasSurfacePadConnections(srj)
  )
}

export function getBgaEscapeRoutingInput({
  inputSrj,
  pointPairs,
  components,
}: BgaEscapeBoard): BgaEscapeRoutingSolverInput | undefined {
  const clearance = inputSrj.minTraceToPadEdgeClearance
  if (clearance === undefined || !supportsBgaEscapeRouting(inputSrj)) return
  if (!pointPairs || !components) {
    throw new Error(
      "BGA routing requires point-paired connections and detected components",
    )
  }
  if (
    pointPairs.some(
      (pair) =>
        pair.pointsToConnect.length !== 2 ||
        pair.pointsToConnect.some((point) => !point.pcb_port_id),
    )
  )
    return

  const terminalIds = pointPairs.flatMap((pair) =>
    pair.pointsToConnect.map((point) => point.pcb_port_id),
  )
  const distinctTerminalIds = new Set(terminalIds)
  // An MST repeats its own hub terminal on several branches. Only terminals
  // shared by distinct original requests have competing copper ownership.
  const sourceTerminalIds = inputSrj.connections.flatMap((connection) =>
    connection.pointsToConnect.map((point) => point.pcb_port_id!),
  )
  const hasSharedTerminal =
    new Set(sourceTerminalIds).size < sourceTerminalIds.length
  const initiallyConnected =
    getInitiallyConnectedMapFromSimpleRouteJson(inputSrj)
  // Only distinct pads joined by fixed copper share a routed component.
  // Repeating an MST hub does not establish a copper connection.
  const terminalComponents = new Set(
    terminalIds.map((id) => initiallyConnected.getNetConnectedToId(id!) ?? id),
  )
  const hasSharedComponent = terminalComponents.size < distinctTerminalIds.size
  // The MST omits branches that supplied copper already connects.
  const connections = inputSrj.connections
    .map((connection) => ({
      ...connection,
      pointsToConnect: connection.pointsToConnect.filter((point) =>
        distinctTerminalIds.has(point.pcb_port_id),
      ),
    }))
    .filter((connection) => connection.pointsToConnect.length >= 2)
  const expectedPairs = connections.reduce(
    (total, connection) =>
      total +
      new Set(
        connection.pointsToConnect.map(
          (point) =>
            initiallyConnected.getNetConnectedToId(point.pcb_port_id!) ??
            point.pcb_port_id,
        ),
      ).size -
      1,
    0,
  )
  if (pointPairs.length !== expectedPairs) return
  const signalLayers = getBgaSignalLayers(inputSrj)
  if (!signalLayers.some((z) => z > 0 && z < inputSrj.layerCount - 1)) return
  const bgaIds = new Set(
    components
      .filter((component) => component.componentKind === "bga")
      .map((component) => component.componentId),
  )
  const bgaPads = inputSrj.obstacles.filter(
    (pad) =>
      pad.shape === "circle" && pad.componentId && bgaIds.has(pad.componentId),
  )
  const bgaPortIds = new Set(
    bgaPads.map((pad) => pad.circuitJsonMetadata?.pcb_port_id),
  )
  // Pad connectivity includes remote terminals on the same net. Only a
  // multi-terminal request between physical BGA pads needs a wide BGA plan.
  const hasBgaMst = connections.some(
    ({ pointsToConnect }) =>
      pointsToConnect.length > 2 &&
      pointsToConnect.every((point) => bgaPortIds.has(point.pcb_port_id!)),
  )
  const ballsByComponent = Map.groupBy(bgaPads, (pad) => pad.componentId)
  const packages = [...ballsByComponent.values()].sort(
    (a, b) => b.length - a.length,
  )
  for (const pads of packages) {
    // Off-grid fiducials belong to the footprint but do not define its ball lattice.
    const balls = getBgaLikeObstacleSubset(pads)
    if (!balls) continue
    const grid = BgaGrid.fromObstacles(balls)
    if (!grid) continue
    const pitch = Math.round(Math.min(grid.pitchX, grid.pitchY) * 1e6) / 1e6
    const freeWidth =
      pitch - Math.max(grid.padWidth, grid.padHeight) - 2 * clearance
    const narrowChannel = inputSrj.connections.some((connection) => {
      const width =
        connection.nominalTraceWidth ??
        connection.width ??
        inputSrj.minTraceWidth
      return freeWidth >= width && freeWidth - width < pitch / cellsPerBallPitch
    })
    const allowsSurfaceStart = narrowChannel || hasSharedComponent
    if (allowsSurfaceStart || hasBgaMst) {
      const routingInput: BgaEscapeRoutingSolverInput = {
        board: {
          bounds: inputSrj.bounds,
          layerCount: inputSrj.layerCount,
          minTraceWidth: inputSrj.minTraceWidth,
          minBoardEdgeClearance: inputSrj.minBoardEdgeClearance,
          minViaHoleEdgeToViaHoleEdgeClearance:
            inputSrj.minViaHoleEdgeToViaHoleEdgeClearance,
          minPadEdgeToPadEdgeClearance:
            inputSrj.minPadEdgeToPadEdgeClearance ?? 0.1,
          traceClearance: clearance,
          viaToPadClearance: getViaToPadClearance(inputSrj) ?? clearance,
          via: getViaDimensions(inputSrj),
          obstacles: inputSrj.obstacles,
          connections,
          fixedTraces: inputSrj.traces,
        },
        pointPairs,
        signalLayers,
        bga: { center: balls[0]!.center, pitch },
      }
      // Preserve reserved escapes when every pad has via access. A pad with
      // no drill access can instead start on its permitted signal surface.
      if (hasLocalThroughViaEscapes(routingInput)) return routingInput
      // A BGA-only MST qualifies a through-via plan. Surface routing needs
      // narrow channels or preconnected pads without competing terminals.
      if (!allowsSurfaceStart || hasSharedTerminal) return
      const surfaceEscapes = new BgaEscapeRoutingSolver(routingInput)
      if (!surfaceEscapes.prepareEscapes()) return
      return routingInput
    }
  }
}
