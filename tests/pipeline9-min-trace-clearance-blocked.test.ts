import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("Pipeline 9 fails when an endpoint is inside another net's required clearance", () => {
  const srj: SimpleRouteJson = {
    minTraceWidth: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    layerCount: 2,
    bounds: { minX: -6, minY: -4, maxX: 6, maxY: 4 },
    obstacles: [
      {
        type: "rect",
        center: { x: -3, y: 0.5 },
        width: 0.2,
        height: 0.2,
        layers: ["top"],
        connectedTo: ["other"],
        circuitJsonMetadata: { pcb_smtpad_id: "foreign" },
      },
    ],
    connections: [
      {
        name: "hv",
        minTraceClearance: 0.5,
        pointsToConnect: [
          { x: -3, y: 0, layer: "top", pointId: "a" },
          { x: 3, y: 0, layer: "top", pointId: "b" },
        ],
      },
    ],
  }
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.solved).toBe(false)
  expect(solver.failed).toBe(true)
  expect(solver.error).toContain("minimum trace clearance of 0.5mm")
})
