import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { loadScenarioBySampleNumber } from "../scripts/benchmark/scenarios"

test("a saved branch inherits its connection's clearance without moving its siblings", async () => {
  const { scenario } = await loadScenarioBySampleNumber("srj23", 8)
  const control = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(scenario),
    { cacheProvider: null },
  )
  control.solve()
  const baseline = control.getOutputSimpleRouteJson().traces!
  const srj = structuredClone(scenario)
  const connection = srj.connections.find((c) => c.name === "source_trace_0")!
  connection.minTraceClearance = 0.2
  const original = srj.traces!.find((trace) =>
    connection.pointsToConnect.every((p) => trace.connectsTo?.includes(p.pointId!)),
  )!
  const siblings = srj.traces!.filter(
    (t) => t.connection_name === original.connection_name && t !== original,
  )
  expect(siblings.length).toBeGreaterThan(0)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.error).toBeFalsy()
  expect(solver.solved).toBe(true)
  const output = solver.getOutputSimpleRouteJson().traces!
  const changed = solver.getMutatedPreloadedTraces().filter(
    (trace) => trace.pcb_trace_id === original.pcb_trace_id,
  )
  expect(changed).toHaveLength(1)
  const [branch] = changed
  expect(branch!.pcb_trace_id).toBe(original.pcb_trace_id)
  expect(branch!.minTraceClearance).toBe(0.2)
  expect(branch!.route).not.toEqual(original.route)
  expect(branch!.route[0]).toEqual(original.route[0])
  expect(branch!.route.at(-1)).toEqual(original.route.at(-1))
  expect(output.filter((t) => t.minTraceClearance)).toEqual(changed)
  // Pipeline 9 also repairs some preloaded branches under ordinary board rules.
  // The one requested clearance must change only this pair relative to that solve.
  expect(output.filter((t) => t.pcb_trace_id !== original.pcb_trace_id)).toEqual(
    baseline.filter((t) => t.pcb_trace_id !== original.pcb_trace_id),
  )
})
