import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"
import inputJson from "../../fixtures/bug-reports/butterstick-coupled-bus-handoff/butterstick-coupled-bus-handoff.srj.json"

test("ButterStick finishes without moving its coupled buses", async (): Promise<void> => {
  const input = structuredClone(inputJson) as SimpleRouteJson
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    capacityDepth: 8,
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  await expect(
    getBugReportSnapshotSvg({
      inputSrj: input,
      srjWithPointPairs: solver.srjWithPointPairs!,
      routedTraces: solver.getOutputSimplifiedPcbTraces(),
      drcOptions: {
        traceClearance: input.minTraceToPadEdgeClearance,
        viaToPadClearance: input.minViaEdgeToPadEdgeClearance,
        viaClearance: input.minViaHoleEdgeToViaHoleEdgeClearance,
      },
    }),
  ).toMatchSvgSnapshot(import.meta.path)
})
