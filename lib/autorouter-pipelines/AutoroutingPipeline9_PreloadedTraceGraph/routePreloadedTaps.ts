import type {
  ConnectionTreeBoard,
  ConnectionTreeTrace,
} from "@tscircuit/solver-utils/connection-tree-routing"
import {
  type Channel,
  buildSurfaceChannelGrid,
  getCopperLayerNames,
  negotiateBranchChannels,
  rawChannelTrace,
} from "@tscircuit/solver-utils/connection-tree-routing/internals"
import type {
  SimpleRouteConnection,
  SimpleRouteJson,
  SingleLayerConnectionPoint,
} from "lib/types"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { getBgaSignalLayers } from "./getBgaSignalLayers"

type TraceWidthMm = number

/** Identify a conducting edge by both port identity and physical position.
 * A net label alone cannot establish that the pads have been joined. */
function getTapChannel({
  connection,
  fixed,
  maxLength,
}: {
  connection: SimpleRouteConnection
  fixed: ConnectionTreeTrace[]
  maxLength: number
}): Channel | undefined {
  if (connection.isOffBoard || connection.externallyConnectedPointIds?.length)
    return
  const points = connection.pointsToConnect
  if (points.length < 2) return
  if (connection.path && (connection.path.length !== 2 || points.length !== 2))
    return
  const pads = points.filter(
    (p): p is SingleLayerConnectionPoint =>
      !!p.pcb_port_id &&
      (p.layer === "top" || p.layer === "bottom") &&
      !p.terminalVia,
  )
  if (pads.length !== points.length) return

  const channel: Channel = {
    connection: { ...connection, pointsToConnect: pads },
    carriers: [],
    allowDirect: true,
    maxLength,
  }
  const ids = new Set(pads.map((p) => p.pcb_port_id))
  if (ids.size !== pads.length) return
  const existing = fixed.filter(
    (t) =>
      t.connectsTo?.length === 2 && t.connectsTo.every((port) => ids.has(port)),
  )
  if (existing.length > 1) return
  const parent = existing[0]
  if (!parent) return channel
  const ends = [parent.route[0], parent.route.at(-1)]
  const attached = pads.filter(
    (p) =>
      parent.connectsTo!.includes(p.pcb_port_id!) &&
      ends.some(
        (q) =>
          q?.route_type === "wire" &&
          q.layer === p.layer &&
          Math.hypot(q.x - p.x, q.y - p.y) < 1e-6,
      ),
  )
  if (attached.length !== 2) return

  // Use the shared electrical owner on a private copy for clearance checks.
  parent.connection_name = connection.name
  channel.attached = attached
  channel.vias = parent.route.filter((p) => p.route_type === "via")
  return channel
}

/** Extend a preloaded path to outstanding taps. Every other requested
 * connection must fit alongside it before this can be a board plan. */
export function routePreloadedTaps({
  srj,
  fine = false,
}: { srj: SimpleRouteJson; fine?: boolean }):
  | Generator<void, ConnectionTreeTrace[] | null>
  | undefined {
  if (!srj.traces?.length || srj.outline?.length) return
  const fixed: ConnectionTreeTrace[] = []
  for (const trace of srj.traces) {
    if (!trace.isFixed) return
    const route = trace.route.filter(
      (p) => p.route_type === "wire" || p.route_type === "via",
    )
    if (route.length !== trace.route.length) return
    fixed.push({ ...trace, route })
  }
  const layers = getCopperLayerNames(srj.layerCount)
  const signalLayers = new Set(getBgaSignalLayers(srj).map((z) => layers[z]!))
  const channels: Channel[] = []
  const maxLength = Math.hypot(
    srj.bounds.maxX - srj.bounds.minX,
    srj.bounds.maxY - srj.bounds.minY,
  )
  for (const connection of srj.connections) {
    const channel = getTapChannel({ connection, fixed, maxLength })
    if (!channel) return
    channels.push(channel)
  }
  if (
    !channels.some(
      (c) =>
        c.attached && c.connection.pointsToConnect.length > c.attached.length,
    )
  )
    return
  const { padDiameter, holeDiameter } = getViaDimensions(srj)
  const groups = Map.groupBy(
    channels,
    ({ connection }): TraceWidthMm =>
      connection.nominalTraceWidth ??
      connection.width ??
      srj.nominalTraceWidth ??
      srj.minTraceWidth,
  )
  const input: ConnectionTreeBoard = {
    ...srj,
    traces: fixed,
    connections: [],
    minViaPadDiameter: padDiameter,
    minViaHoleDiameter: holeDiameter,
  }
  return routeGroups({ input, groups, signalLayers, fine })
}

// Each raster has one physical wire width. Subsequent groups see the
// preceding wires at their original widths as well as the fixed copper.
function* routeGroups({
  input,
  groups,
  signalLayers,
  fine,
}: {
  fine: boolean
  input: ConnectionTreeBoard
  groups: Map<TraceWidthMm, Channel[]>
  signalLayers: Set<string>
}): Generator<void, ConnectionTreeTrace[] | null> {
  const traces = input.traces!.slice()
  for (const [width, channels] of groups) {
    const connections = channels.map((c) => c.connection)
    const grid = buildSurfaceChannelGrid({
      input: { ...input, connections, traces },
      connections,
      alignLaunches: true,
      fine,
      traceWidth: () => width,
      signalLayers,
    })
    if (!grid) return null
    const carriers = grid.layers.map((_, i) => i)
    for (const channel of channels) channel.carriers = carriers
    const paths = yield* negotiateBranchChannels({ grid, channels })
    if (!paths) return null
    for (const [i, branches] of paths.entries()) {
      for (const { from, to, path } of branches) {
        const connection = { ...connections[i]!, pointsToConnect: [from, to] }
        const trace = rawChannelTrace({
          input,
          connection,
          grid,
          cells: path.cells,
        })
        trace.pcb_trace_id = `tap_${traces.length}`
        traces.push(trace)
      }
    }
  }
  return traces
}
