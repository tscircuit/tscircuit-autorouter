import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import "bun-match-svg"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"

const input = JSON.parse(
  gunzipSync(
    Uint8Array.from(
      readFileSync(
        new URL(
          "../fixtures/h616-native-clock-handoff.srj.json.gz",
          import.meta.url,
        ),
      ),
    ),
  ).toString("utf8"),
) as SimpleRouteJson

test("routes the H616 clock branches beside the completed native buses", async (): Promise<void> => {
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  const traces = solver.getOutputSimplifiedPcbTraces()
  expect(traces).toHaveLength(5)
  await expect(
    getBugReportSnapshotSvg(
      {
        inputSrj: input,
        srjWithPointPairs: solver.srjWithPointPairs!,
        routedTraces: traces,
      },
      { bounds: { minX: -13, maxX: 12, minY: 2, maxY: 19 } },
    ).replace(/[ \t]+$/gm, ""),
  ).toMatchSvgSnapshot(import.meta.path)
})
