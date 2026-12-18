import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"
import { checkTraceContinuity } from "lib/utils/autorouting-drc/checkTraceContinuity"

test("OrangeCrab completes native DDR routing with fixed copper and declared clearances", async (): Promise<void> => {
  const input: SimpleRouteJson = JSON.parse(
    gunzipSync(
      new Uint8Array(
        readFileSync(
          new URL(
            "../fixtures/assets/orangecrab-native-remaining.srj.json.gz",
            import.meta.url,
          ),
        ),
      ),
    ).toString("utf8"),
  )
  const original = structuredClone(input)
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  pipeline.solve()
  expect(pipeline.error).toBeNull()
  expect(pipeline.solved).toBeTrue()
  expect(input).toEqual(original)
  const snapshotInput = {
    inputSrj: input,
    srjWithPointPairs: pipeline.srjWithPointPairs!,
    routedTraces: pipeline.getOutputSimplifiedPcbTraces(),
    includeBoardClearance: true,
    drcOptions: {
      traceClearance: input.minTraceToPadEdgeClearance,
      viaToPadClearance: input.minViaEdgeToPadEdgeClearance,
      viaClearance: input.minViaHoleEdgeToViaHoleEdgeClearance,
      holeClearance: input.minTraceToHoleEdgeClearance,
    },
  }
  const { circuitJson, errors } = evaluateRelaxedDrc(snapshotInput)
  expect(errors).toEqual([])
  expect(checkTraceContinuity(circuitJson)).toEqual([])
  await expect(getBugReportSnapshotSvg(snapshotInput)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
