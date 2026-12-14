import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"
import { getDifferentialPairsForPostProcessing } from "lib/utils/getDifferentialPairsForPostProcessing"

function createTerminatedDifferentialPairSrj(): SimpleRouteJson {
  return {
    layerCount: 2,
    minTraceWidth: 0.15,
    minViaDiameter: 0.3,
    minViaHoleDiameter: 0.15,
    minTraceToPadEdgeClearance: 0.125,
    defaultObstacleMargin: 0.125,
    bounds: { minX: 0, maxX: 16, minY: 0, maxY: 10 },
    obstacles: [],
    differentialPairs: [
      {
        connectionNames: ["clk_p", "clk_n"],
        lengthTolerance: 0.25,
      },
    ],
    connections: [
      {
        name: "clk_p",
        netConnectionName: "net_clk_p",
        pointsToConnect: [
          { pointId: "mcu_p", x: 2, y: 6, layer: "top" },
          { pointId: "ddr_p", x: 14, y: 6, layer: "top" },
        ],
      },
      {
        name: "net_clk_p",
        pointsToConnect: [
          { pointId: "mcu_p", x: 2, y: 6, layer: "top" },
          { pointId: "term_p", x: 8, y: 7.5, layer: "top" },
        ],
      },
      {
        name: "clk_n",
        netConnectionName: "net_clk_n",
        pointsToConnect: [
          { pointId: "mcu_n", x: 2, y: 4, layer: "top" },
          { pointId: "ddr_n", x: 14, y: 4, layer: "top" },
        ],
      },
      {
        name: "net_clk_n",
        pointsToConnect: [
          { pointId: "mcu_n", x: 2, y: 4, layer: "top" },
          { pointId: "term_n", x: 8, y: 2.5, layer: "top" },
        ],
      },
    ],
  }
}

test("Pipeline9 keeps shared-net terminated differential pairs intact for coupled post-processing", (): void => {
  const input = createTerminatedDifferentialPairSrj()
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(input),
    { cacheProvider: null },
  )
  solver.solve()

  expect(solver.failed, solver.error ?? "").toBe(false)
  expect(solver.solved).toBe(true)

  const resolved = getDifferentialPairsForPostProcessing({
    pipelineName: "Pipeline9",
    srj: solver.srj,
    pointPairConnections: solver.netToPointPairsSolver!.newConnections,
    pathHopsByConnectionName:
      solver.netToPointPairsSolver!.pathHopsByConnectionName,
    hdRoutes: solver.effortCleanupSolver!.getOutput(),
  })

  expect(resolved.differentialPairs).toHaveLength(1)
  expect(resolved.differentialPairLanes).toHaveLength(0)
  expect(solver.getOutputSimplifiedPcbTraces()).toHaveLength(4)
})

test("resolves pre-split multi-hop MST differential pair chains into length-matching lanes", (): void => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.15,
    bounds: { minX: 0, maxX: 20, minY: 0, maxY: 10 },
    obstacles: [],
    differentialPairs: [
      {
        connectionNames: ["clk_p", "clk_n"],
        lengthTolerance: 0.25,
      },
    ],
    connections: [
      {
        name: "clk_p",
        pointsToConnect: [
          { pointId: "mcu_p", x: 2, y: 6, layer: "top" },
          { pointId: "ddr_p", x: 14, y: 6, layer: "top" },
        ],
      },
      {
        name: "clk_n",
        pointsToConnect: [
          { pointId: "mcu_n", x: 2, y: 4, layer: "top" },
          { pointId: "ddr_n", x: 14, y: 4, layer: "top" },
        ],
      },
    ],
  }

  const resolved = getDifferentialPairsForPostProcessing({
    pipelineName: "Pipeline9",
    srj,
    pointPairConnections: [
      {
        name: "clk_p_mst0",
        __rootConnectionNames: ["clk_p", "net_clk_p"],
        pointsToConnect: [
          { pointId: "mcu_p", x: 2, y: 6, layer: "top" },
          { pointId: "term_p", x: 8, y: 6, layer: "top" },
        ],
      },
      {
        name: "clk_p_mst1",
        __rootConnectionNames: ["clk_p", "net_clk_p"],
        pointsToConnect: [
          { pointId: "term_p", x: 8, y: 6, layer: "top" },
          { pointId: "ddr_p", x: 14, y: 6, layer: "top" },
        ],
      },
      {
        name: "clk_n_mst0",
        __rootConnectionNames: ["clk_n", "net_clk_n"],
        pointsToConnect: [
          { pointId: "mcu_n", x: 2, y: 4, layer: "top" },
          { pointId: "term_n", x: 8, y: 4, layer: "top" },
        ],
      },
      {
        name: "clk_n_mst1",
        __rootConnectionNames: ["clk_n", "net_clk_n"],
        pointsToConnect: [
          { pointId: "term_n", x: 8, y: 4, layer: "top" },
          { pointId: "ddr_n", x: 14, y: 4, layer: "top" },
        ],
      },
    ],
    pathHopsByConnectionName: new Map(),
    hdRoutes: [
      {
        connectionName: "clk_p_mst0",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 2, y: 6, z: 0 },
          { x: 8, y: 6, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "clk_p_mst1",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 8, y: 6, z: 0 },
          { x: 14, y: 6, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "clk_n_mst0",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 2, y: 4, z: 0 },
          { x: 8, y: 4, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "clk_n_mst1",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 8, y: 4, z: 0 },
          { x: 14, y: 4, z: 0 },
        ],
        vias: [],
      },
    ],
  })

  expect(resolved.differentialPairs).toHaveLength(0)
  expect(resolved.differentialPairLanes).toEqual([
    {
      connectionNames: [
        ["clk_p_mst0", "clk_p_mst1"],
        ["clk_n_mst0", "clk_n_mst1"],
      ],
      lengthTolerance: 0.25,
    },
  ])
})
