import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("omitted and zero trace clearance leave the optional reroute stage disabled", () => {
  for (const rule of [{}, { minTraceClearance: 0 }]) {
    const input: SimpleRouteJson = {
      layerCount: 2,
      minTraceWidth: 0.2,
      obstacles: [],
      bounds: { minX: -4, maxX: 4, minY: -3, maxY: 3 },
      connections: [
        {
          name: "signal",
          ...rule,
          pointsToConnect: [
            { x: -2, y: 0, layer: "top" },
            { x: 2, y: 0, layer: "top" },
          ],
        },
      ],
    }
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.error).toBeFalsy()
    expect(solver.solved).toBe(true)
    expect(solver.exactRerouteSolver!.params.isEnabled).toBe(false)
    expect(solver.getOutputSimplifiedPcbTraces()).toHaveLength(1)
  }
})
