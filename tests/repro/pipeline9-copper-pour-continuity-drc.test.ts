import { expect, test } from "bun:test"
import bugReport from "../../fixtures/features/pour-via-escape/pour-via-escape01.json" with {
  type: "json",
}
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson } from "lib/types"
import { getLastStepSvg } from "../fixtures/getLastStepSvg"

const srj = bugReport.simple_route_json as SimpleRouteJson

test("Pipeline9 copper-pour DRC recognizes escape-via plane continuity without spurious repair", async () => {
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj)
  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)
  expect(
    solver.pipeline9JointDrcRepairSolver?.stats.initialJointDrcIssueCount,
  ).toBe(0)

  const evaluateDrc = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: srj,
    srjWithPointPairs: solver.srjWithPointPairs!,
    includeBoardClearance: true,
    drcOptions: {
      traceClearance: srj.minTraceToPadEdgeClearance ?? 0.1,
      viaClearance: srj.minViaHoleEdgeToViaHoleEdgeClearance ?? 0.1,
    },
  })
  const drc = evaluateDrc(solver.getOutputSimplifiedPcbTraces())
  expect(drc.errors).toEqual([])

  await expect(
    getLastStepSvg(solver.visualizeFinalOutput()),
  ).toMatchSvgSnapshot(import.meta.path)
})
