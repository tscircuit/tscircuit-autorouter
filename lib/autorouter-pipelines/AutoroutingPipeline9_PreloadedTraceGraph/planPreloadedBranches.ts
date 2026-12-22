import {
  validateOriginalEndpointConnectivity,
  validateRoutedCopperDrc,
} from "@tscircuit/fanout-solver"
import {
  routeConnectionTrees,
  type ConnectionTreeTrace,
} from "@tscircuit/solver-utils/connection-tree-routing"
import type {
  SingleLayerConnectionPoint,
  SimpleRouteConnection,
  SimpleRouteJson,
  SimplifiedPcbTrace,
} from "lib/types"
import { convertSrjToGraphicsObject } from "lib/utils/convertSrjToGraphicsObject"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import {
  type CompletedBoardPlan,
  isBoardPlanClear,
} from "./getBgaEscapeHdRoutes"
import { getRectangularTapBoard } from "./getRectangularTapBoard"
import { routePreloadedTaps } from "./routePreloadedTaps"

type Wire = Extract<
  ConnectionTreeTrace["route"][number],
  { route_type: "wire" }
>
type BranchRouting = NonNullable<ReturnType<typeof routeConnectionTrees>>
type BoardPlanning = Generator<void, CompletedBoardPlan | undefined>

function touchesPort({
  obstacles,
  wire,
  port,
  name,
}: {
  obstacles: SimpleRouteJson["obstacles"]
  wire: Wire
  port: string
  name: string
}): boolean {
  return obstacles.some(
    (pad) =>
      Math.abs(wire.x - pad.center.x) < 1e-6 &&
      Math.abs(wire.y - pad.center.y) < 1e-6 &&
      pad.layers.includes(wire.layer) &&
      pad.connectedTo.includes(port) &&
      pad.connectedTo.includes(name),
  )
}

/** Turn only complete, identified pad-to-pad copper into existing tree edges. */
export function planPreloadedBranches(
  srj: SimpleRouteJson,
): BoardPlanning | undefined {
  if (
    !srj.traces?.length ||
    !srj.connections.some((c) => c.pointsToConnect.length > 2) ||
    srj.buses?.length ||
    srj.differentialPairs?.length ||
    srj.jumpers?.length ||
    srj.allowJumpers ||
    srj.allowBlindAndBuriedVias ||
    srj.obstacles.some(
      (pad) =>
        (srj.layerCount === 2 && pad.isCopperPour) ||
        pad.isFanoutSourceKeepout ||
        pad.representsFutureVia,
    )
  )
    return

  // The two-layer tree planner also supports pads without a ball grid.
  const surface = planSurfaceBranches(srj)
  if (surface) return surface

  const board = getRectangularTapBoard(srj)
  if (!board) return
  const taps = routePreloadedTaps({ srj: board })
  if (taps) return planTaps({ srj, board, taps })
}

function* planTaps({
  srj,
  board,
  taps,
}: {
  srj: SimpleRouteJson
  board: SimpleRouteJson
  taps: BranchRouting
}): BoardPlanning {
  const plan = yield* completeBranches(srj, taps)
  if (plan) return plan

  // A narrow corridor between fixed traces can disappear on the coarse
  // grid. Refine once and validate the resulting copper at full width.
  const fine = routePreloadedTaps({ srj: board, fine: true })
  if (fine) return yield* completeBranches(srj, fine)
}

function planSurfaceBranches(srj: SimpleRouteJson): BoardPlanning | undefined {
  if (
    srj.layerCount !== 2 ||
    (srj.nominalTraceWidth && srj.nominalTraceWidth !== srj.minTraceWidth)
  )
    return
  const connections: (Omit<SimpleRouteConnection, "pointsToConnect"> & {
    pointsToConnect: SingleLayerConnectionPoint[]
  })[] = []
  const fixedTraces: ConnectionTreeTrace[] = []
  const names = new Set(srj.connections.map((c) => c.name))
  for (const trace of srj.traces!) {
    const { connection_name: name, connectsTo, route } = trace
    if (!trace.isFixed || connectsTo?.length !== 2 || names.has(name)) return
    const start = route[0]
    const end = route.at(-1)
    if (start?.route_type !== "wire" || end?.route_type !== "wire") return
    if (connectsTo[0] === connectsTo[1]) return
    const { obstacles } = srj
    if (!touchesPort({ obstacles, wire: start, port: connectsTo[0], name }))
      return
    if (!touchesPort({ obstacles, wire: end, port: connectsTo[1], name }))
      return
    const copper = route.filter(
      (p) => p.route_type === "wire" || p.route_type === "via",
    )
    if (copper.length !== route.length) return
    names.add(name)
    fixedTraces.push({ ...trace, route: copper })
    connections.push({
      name,
      source_trace_id: trace.source_trace_id,
      pointsToConnect: [
        { ...start, pcb_port_id: connectsTo[0] },
        { ...end, pcb_port_id: connectsTo[1] },
      ],
    })
  }
  for (const c of srj.connections) {
    if (
      c.path ||
      c.isOffBoard ||
      c.externallyConnectedPointIds?.length ||
      c.pointsToConnect.length < 2
    )
      return
    const pointsToConnect = c.pointsToConnect.filter(
      (p): p is SingleLayerConnectionPoint =>
        p.layer === "top" && !p.terminalVia,
    )
    if (pointsToConnect.length !== c.pointsToConnect.length) return
    connections.push({ ...c, pointsToConnect })
  }
  const input = {
    ...srj,
    defaultObstacleMargin:
      srj.defaultObstacleMargin ?? srj.minTraceToPadEdgeClearance,
    connections,
    traces: [],
    buses: undefined,
    differentialPairs: undefined,
  } satisfies SimpleRouteJson
  const routing = routeConnectionTrees({
    input,
    fixedTraces,
    validateRoutes: (traces) => validateBranchCopper(input, traces),
  })
  if (routing) return completeBranches(srj, routing)
}

function validateBranchCopper(
  input: SimpleRouteJson,
  traces: ConnectionTreeTrace[],
): boolean {
  const inputSrj = {
    ...input,
    obstacles: input.obstacles.map((pad) => ({
      ...pad,
      type: "rect" as const,
    })),
  }
  const routedSrj = {
    ...inputSrj,
    traces: traces.map((trace) => {
      if (!trace.connection_name) throw new Error("Missing branch owner")
      return { ...trace, connection_name: trace.connection_name }
    }),
  }
  const connectivity = validateOriginalEndpointConnectivity({
    inputSrj,
    routedSrj,
  })
  return (
    connectivity.valid &&
    connectivity.connectedConnectionCount === input.connections.length &&
    validateRoutedCopperDrc({
      inputSrj,
      routedSrj,
      clearance: input.defaultObstacleMargin!,
    }).valid
  )
}

// A branch ends on a pad or on an earlier branch of its own net. Its
// physical endpoints replace the preliminary pad-to-pad spanning tree.
function* completeBranches(
  inputSrj: SimpleRouteJson,
  routing: BranchRouting,
): BoardPlanning {
  const copper = yield* routing
  if (!copper) return
  const traces: SimplifiedPcbTrace[] = []
  const branchPairs: SimpleRouteConnection[] = []
  const routes: CompletedBoardPlan["routes"] = []
  const { padDiameter } = getViaDimensions(inputSrj)
  const fixed = inputSrj.traces!
  const roots = new Set(inputSrj.connections.map((c) => c.name))
  for (const trace of copper.slice(fixed.length)) {
    const root = trace.connection_name
    if (!root || !roots.has(root))
      throw new Error("Routed branch does not belong to an open connection")
    const name = root + "_" + trace.pcb_trace_id
    const wires = trace.route.filter((p): p is Wire => p.route_type === "wire")
    const vias = trace.route.filter((p) => p.route_type === "via")
    const first = wires[0]
    const last = wires.at(-1)
    if (!first || !last) throw new Error("Routed branch has no wire endpoints")
    traces.push({ ...trace, connection_name: root })
    branchPairs.push({
      name,
      __rootConnectionNames: [root],
      pointsToConnect: [first, last],
    })
    routes.push({
      connectionName: name,
      rootConnectionName: root,
      traceThickness: first.width,
      viaDiameter: padDiameter,
      route: wires.map(({ x, y, layer }) => ({
        x,
        y,
        z: mapLayerNameToZ(layer, inputSrj.layerCount),
      })),
      vias: vias.map(({ x, y }) => ({ x, y })),
    })
  }
  if (!isBoardPlanClear({ inputSrj, pointPairs: branchPairs, traces })) return
  return {
    branchPairs,
    routes,
    graphics: convertSrjToGraphicsObject({
      ...inputSrj,
      traces: [...fixed, ...traces],
    }),
  }
}
