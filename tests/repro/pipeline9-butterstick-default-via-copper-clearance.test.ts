import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson } from "lib/types"
import inputJson from "../../fixtures/bug-reports/butterstick-coupled-bus-handoff/butterstick-coupled-bus-handoff.srj.json"

test("ButterStick via placement respects the default copper spacing", (): void => {
  const input = structuredClone(inputJson) as SimpleRouteJson
  // The omitted board rule still means 0.1 mm in final validation.
  delete input.minPadEdgeToPadEdgeClearance
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    capacityDepth: 8,
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.solved, solver.error ?? "").toBe(true)
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: input,
    srjWithPointPairs: solver.srjWithPointPairs!,
    includeBoardClearance: true,
    clearanceTolerance: 1e-9,
    drcOptions: {
      traceClearance: input.minTraceToPadEdgeClearance,
      viaToPadClearance: input.minViaEdgeToPadEdgeClearance,
      viaClearance: input.minViaHoleEdgeToViaHoleEdgeClearance,
    },
  })
  expect(evaluate(solver.getOutputSimplifiedPcbTraces()).errors).toEqual([])
})
