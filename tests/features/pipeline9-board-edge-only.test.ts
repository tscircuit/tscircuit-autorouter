import { expect, test } from "bun:test"
import { Pipeline9BoardEdgeRepairSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9BoardEdgeRepairSolver"
import { Pipeline9JointDrcRepairSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9JointDrcRepairSolver"
import { getPipeline9DrcErrors } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/pipeline9JointDrcRepairUtils"
import type { SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("a board-edge finding alone starts regional repair on a rectangular board", () => {
  const routes: HighDensityRoute[] = [
    {
      connectionName: "signal",
      traceThickness: 0.2,
      viaDiameter: 0.4,
      vias: [],
      route: [
        { x: 2, y: 2, z: 0, pcb_port_id: "a" },
        { x: 4, y: 0.15, z: 0 },
        { x: 6, y: 2, z: 0, pcb_port_id: "b" },
      ],
    },
  ]
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.2,
    minBoardEdgeClearance: 0.3,
    bounds: { minX: 0, minY: 0, maxX: 8, maxY: 6 },
    obstacles: [2, 6].map((x, i) => ({
      type: "rect",
      center: { x, y: 2 },
      width: 0.6,
      height: 0.6,
      layers: ["top"],
      connectedTo: ["signal", i === 0 ? "a" : "b"],
    })),
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 2, y: 2, layer: "top", pcb_port_id: "a" },
          { x: 6, y: 2, layer: "top", pcb_port_id: "b" },
        ],
      },
    ],
  }
  const connMap = getConnectivityMapFromSimpleRouteJson(srj)
  const joint = new Pipeline9JointDrcRepairSolver({
    srj,
    srjWithPointPairs: srj,
    originalSrj: srj,
    newConnections: srj.connections,
    newHdRoutes: structuredClone(routes),
    updatedPreloadedTraces: [],
    mutatedPreloadedTraceIds: new Set(),
    connMap,
    obstacles: srj.obstacles,
    layerCount: 2,
    defaultViaDiameter: 0.4,
    defaultViaHoleDiameter: 0.2,
    effort: 1,
    colorMap: {},
  })
  joint.solve()
  const context = joint.getRegionalRepairContext()!
  const before = getPipeline9DrcErrors(context.drcEvaluator, routes)
  expect(before.length).toBeGreaterThan(0)
  expect(
    before.every((error) => error.minimum_board_edge_clearance === 0.3),
  ).toBeTrue()

  const solver = new Pipeline9BoardEdgeRepairSolver({
    routes,
    originalSrj: srj,
    newConnections: srj.connections,
    connMap,
    viaHoleDiameter: 0.2,
    effort: 1,
    context,
  })
  solver.step()
  expect(solver.stats.attempted).toBeTrue()
  expect(solver.solved).toBeFalse()
  solver.solve()
  expect(solver.stats.accepted).toBeTrue()
  const repaired = solver.getOutput()
  expect(getPipeline9DrcErrors(context.drcEvaluator, repaired)).toEqual([])
  expect(solver.visualize().lines?.length).toBeGreaterThan(0)

  // The same stage must leave an already-clean route alone.
  const clean = new Pipeline9BoardEdgeRepairSolver({
    ...solver.params,
    routes: repaired,
  })
  clean.solve()
  expect(clean.stats.attempted).toBeFalse()
  expect(clean.getOutput()).toBe(repaired)
})
