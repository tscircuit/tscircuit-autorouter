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
  const repair = solver.exactRerouteSolver!
  if (input.connections.some((connection) => connection.minTraceClearance)) {
    expect(repair.stats.acceptedAttemptCount).toBeGreaterThan(0)
  } else {
    expect(repair.params.isEnabled).toBe(false)
  }
  const traces = solver.getOutputSimpleRouteJson().traces!
  return new Map(traces.map((trace) => [trace.connection_name, trace]))
}

test("only the affected pair moves when routing or reusing saved traces", () => {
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
  const hv = { ...connection("hv", 1, 0), path: ["hv_a", "hv_b"] }
  const signal = connection("signal", 5, 0.4)
  const controls = [connection("a", 1, 2), connection("b", 1, 2.5)]
  const board: SimpleRouteJson = {
    minTraceWidth: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    layerCount: 1,
    bounds: { minX: -7, minY: -4, maxX: 7, maxY: 4 },
    obstacles: [],
    connections: [hv, signal, ...controls],
  }
  const baseline = route(board)
  expect(minimumWireGap(baseline.get("hv")!, baseline.get("signal")!)).toBeCloseTo(0.2)
  expect(minimumWireGap(baseline.get("a")!, baseline.get("b")!)).toBeCloseTo(0.3)

  const protectedHv = { ...hv, minTraceClearance: 0.5 }
  const fresh = route({ ...board, connections: [protectedHv, signal, ...controls] })
  const saved = route({
    ...board,
    connections: [signal, protectedHv, ...controls],
    traces: [...baseline.values()].map((trace) => ({
      ...trace,
      isFixed: trace.connection_name === "hv",
    })),
  })
  for (const traces of [fresh, saved]) {
    const gap = minimumWireGap(traces.get("hv")!, traces.get("signal")!)
    expect(gap).toBeGreaterThanOrEqual(0.5 - 1e-6)
    expect(traces.get("a")!.route).toEqual(baseline.get("a")!.route)
    expect(traces.get("b")!.route).toEqual(baseline.get("b")!.route)
  }
  expect(saved.get("hv")!.route).toEqual(baseline.get("hv")!.route)
  expect(saved.get("signal")!.__replaces_pcb_trace_id).toBe(
    baseline.get("signal")!.pcb_trace_id,
  )
})
