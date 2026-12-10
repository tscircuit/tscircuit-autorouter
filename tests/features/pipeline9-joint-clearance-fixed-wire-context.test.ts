import { expect, test } from "bun:test"
import { Pipeline9JointDrcRepairSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9JointDrcRepairSolver"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("joint repair resolves a small clearance deficit without moving fixed copper", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    minTraceToPadEdgeClearance: 0.1,
    minViaDiameter: 0.3,
    minViaHoleDiameter: 0.15,
    bounds: { minX: -4, minY: -2, maxX: 4, maxY: 2 },
    obstacles: [],
    connections: [
      {
        name: "new",
        pointsToConnect: [
          { x: -2, y: 0.5, layer: "top" },
          { x: 2, y: 0.5, layer: "top" },
        ],
      },
      {
        name: "fixed",
        pointsToConnect: [
          { x: -3, y: 0, layer: "top" },
          { x: 3, y: 0, layer: "top" },
        ],
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "fixed-copper",
        connection_name: "fixed",
        isFixed: true,
        route: [
          { route_type: "wire", x: -3, y: 0, layer: "top", width: 0.1 },
          { route_type: "wire", x: 3, y: 0, layer: "top", width: 0.1 },
        ],
      },
    ],
  }
  const route: HighDensityRoute = {
    connectionName: "new",
    rootConnectionName: "new",
    traceThickness: 0.1,
    viaDiameter: 0.3,
    vias: [],
    route: [
      { x: -2, y: 0.5, z: 0 },
      { x: -1, y: 0.198, z: 0 },
      { x: 1, y: 0.198, z: 0 },
      { x: 2, y: 0.5, z: 0 },
    ],
  }
  for (const connection of input.connections) {
    for (const [index, point] of connection.pointsToConnect.entries()) {
      point.pcb_port_id = `${connection.name}_${index}`
      input.obstacles.push({
        type: "rect",
        center: { x: point.x, y: point.y },
        width: 0.25,
        height: 0.25,
        layers: ["top"],
        connectedTo: [connection.name, point.pcb_port_id],
        circuitJsonMetadata: {
          pcb_port_id: point.pcb_port_id,
          pcb_smtpad_id: `pad_${point.pcb_port_id}`,
        },
      })
    }
  }
  route.route[0]!.pcb_port_id = "new_0"
  route.route.at(-1)!.pcb_port_id = "new_1"
  const original = structuredClone(input)
  const pointPairs = { ...input, connections: [input.connections[0]!] }
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: input,
    srjWithPointPairs: pointPairs,
    clearanceTolerance: 1e-8,
    drcOptions: { traceClearance: 0.1, viaClearance: 0.1 },
  })
  const before = {
    type: "pcb_trace" as const,
    pcb_trace_id: "new-copper",
    connection_name: "new",
    route: convertHdRouteToSimplifiedRoute(route, 2, {
      defaultViaHoleDiameter: 0.15,
    }),
  }
  expect(evaluate([before]).errors.length).toBeGreaterThan(0)
  const solver = new Pipeline9JointDrcRepairSolver({
    srj: input,
    srjWithPointPairs: pointPairs,
    originalSrj: input,
    newConnections: pointPairs.connections,
    newHdRoutes: [route],
    updatedPreloadedTraces: input.traces!,
    mutatedPreloadedTraceIds: new Set(),
    connMap: getConnectivityMapFromSimpleRouteJson(input),
    obstacles: input.obstacles,
    layerCount: 2,
    defaultViaDiameter: 0.3,
    defaultViaHoleDiameter: 0.15,
    effort: 1,
    colorMap: {},
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)
  const output = solver.getOutput().map((result, index) => ({
    type: "pcb_trace" as const,
    pcb_trace_id: `new-copper-${index}`,
    connection_name: result.connectionName,
    route: convertHdRouteToSimplifiedRoute(result, 2, {
      defaultViaHoleDiameter: 0.15,
    }),
  }))
  expect(evaluate(output).errors).toHaveLength(0)
  expect(solver.getUpdatedPreloadedTraces()).toEqual(original.traces!)
  expect(input).toEqual(original)
})
