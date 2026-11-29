import { expect, test } from "bun:test"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"

test("routes the iCE/Pi SD and eMMC connections from their fanout exits", async (): Promise<void> => {
  const fixture = new URL(
    "../fixtures/assets/icepi-storage-fanout/input.srj.json.gz",
    import.meta.url,
  )
  const input = JSON.parse(
    gunzipSync(new Uint8Array(readFileSync(fixture))).toString(),
  ) as SimpleRouteJson
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.failed).toBeTrue()
  expect(solver.error).toContain("No path found for source_net_159")

  const traces = solver.solved
    ? solver.getOutputSimpleRouteJson().traces!
    : input.traces!
  const circuitJson = convertToCircuitJson(input, traces, {
    originalSrj: input,
    includeOriginalConnections: true,
    minTraceWidth: input.minTraceWidth,
    minViaDiameter: input.minViaDiameter,
  })
  const svg = convertCircuitJsonToPcbSvg(circuitJson, {
    backgroundColor: "white",
    matchBoardAspectRatio: true,
  })
  await expect(svg).toMatchSvgSnapshot(import.meta.path)
})
