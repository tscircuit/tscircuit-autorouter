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
  expect(solver.solved).toBeTrue()
  const routed = solver.getOutputSimplifiedPcbTraces().filter(
    (trace) => trace.__replaces_pcb_trace_id === undefined,
  )
  expect(new Set(routed.map((trace) => trace.connection_name))).toEqual(
    new Set(input.connections.map((connection) => connection.name)),
  )

  const traces = solver.getOutputSimpleRouteJson().traces!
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
