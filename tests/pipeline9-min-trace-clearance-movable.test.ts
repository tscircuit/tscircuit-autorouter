import { expect, test } from "bun:test"
import { minimumWireGap } from "./fixtures/minimumWireGap"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteConnection, SimpleRouteJson } from "lib/types"

test("movable traces honor a single path clearance in either order without widening unrelated gaps", () => {
  const connection = (
    name: string,
    x: number,
    y: number,
  ): SimpleRouteConnection => ({
    name,
    pointsToConnect: [
      { x: -x, y, layer: "top", pointId: name + "_a" },
      { x, y, layer: "top", pointId: name + "_b" },
    ],
  })
  const hv = {
    ...connection("hv", 1, 0),
    path: ["hv_a", "hv_b"],
    minTraceClearance: 0.5,
  }
  const signal = connection("signal", 5, 0.4)
  for (const pair of [
    [hv, signal],
    [signal, hv],
  ]) {
    const srj: SimpleRouteJson = {
      minTraceWidth: 0.2,
      minTraceToPadEdgeClearance: 0.1,
      layerCount: 1,
      bounds: { minX: -7, minY: -4, maxX: 7, maxY: 4 },
      obstacles: [],
      connections: [...pair, connection("a", 1, 2), connection("b", 1, 2.4)],
    }
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.error).toBeFalsy()
    const traces = solver.getOutputSimplifiedPcbTraces()
    const byName = new Map(
      traces.map((trace) => [trace.connection_name, trace]),
    )
    const protectedGap = minimumWireGap(
      byName.get("hv")!,
      byName.get("signal")!,
    )
    const otherGap = minimumWireGap(byName.get("a")!, byName.get("b")!)
    expect(protectedGap).toBeGreaterThanOrEqual(0.5 - 1e-6)
    expect(otherGap).toBeGreaterThanOrEqual(0.1 - 1e-6)
    expect(otherGap).toBeLessThan(0.5)
  }
})
