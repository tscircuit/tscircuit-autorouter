import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import { createBlockedHopBoard } from "../fixtures/createBlockedHopBoard"

test("shows the layer change in the via-in-pad detour", async (): Promise<void> => {
  const inputSrj = createBlockedHopBoard((point) => point)
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(inputSrj),
    { cacheProvider: null },
  )
  solver.solve()
  expect(solver.solved).toBeTrue()

  const svg = getBugReportSnapshotSvg({
    inputSrj,
    srjWithPointPairs: solver.srjWithPointPairs!,
    routedTraces: solver.getOutputSimplifiedPcbTraces(),
  })
  await expect(svg).toMatchSvgSnapshot(import.meta.path)
})
