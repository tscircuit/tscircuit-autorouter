import { expect, test } from "bun:test"
import { minimumWireGap } from "./fixtures/minimumWireGap"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type {
  SimpleRouteConnection,
  SimpleRouteJson,
  SimplifiedPcbTrace,
} from "lib/types"

function route(input: SimpleRouteJson): Map<string, SimplifiedPcbTrace> {
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.error).toBeFalsy()
  const traces = solver.getOutputSimplifiedPcbTraces()
  return new Map(traces.map((trace) => [trace.connection_name, trace]))
}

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
  for (const order of [
    [hv, signal],
    [signal, hv],
  ]) {
    // The closer control also exercises a pre-existing DRC error in one
    // routing order. A clearance on HV must not reroute those distant wires.
    for (const y of [2.4, 2.5]) {
      const srj: SimpleRouteJson = {
        minTraceWidth: 0.2,
        minTraceToPadEdgeClearance: 0.1,
        layerCount: 1,
        bounds: { minX: -7, minY: -4, maxX: 7, maxY: 4 },
        obstacles: [],
        connections: [...order, connection("a", 1, 2), connection("b", 1, y)],
      }
      const control = structuredClone(srj)
      delete control.connections.find((c) => c.name === "hv")!.minTraceClearance
      const baseline = route(control)
      const protectedRoutes = route(srj)
      const gap = minimumWireGap(
        protectedRoutes.get("hv")!,
        protectedRoutes.get("signal")!,
      )
      expect(gap).toBeGreaterThanOrEqual(0.5 - 1e-6)
      const a = protectedRoutes.get("a")!
      const b = protectedRoutes.get("b")!
      expect(a.route).toEqual(baseline.get("a")!.route)
      expect(b.route).toEqual(baseline.get("b")!.route)
      expect(minimumWireGap(a, b)).toBeLessThan(0.5)
      if (y === 2.5) expect(minimumWireGap(a, b)).toBeCloseTo(0.3, 6)
    }
  }
})
