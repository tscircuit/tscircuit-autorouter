import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"

test("H616 signals and power stop beside eight layers of completed DDR copper", async (): Promise<void> => {
  const fixtureUrl = new URL(
    "../fixtures/assets/h616-eight-layer-ddr-handoff.srj.json.gz",
    import.meta.url,
  )
  const { inputSrj, preloadedConnections } = JSON.parse(
    new TextDecoder().decode(
      Bun.gunzipSync(await Bun.file(fixtureUrl).bytes()),
    ),
  ) as {
    inputSrj: SimpleRouteJson
    preloadedConnections: SimpleRouteJson["connections"]
  }
  expect(inputSrj.layerCount).toBe(8)
  expect(preloadedConnections).toHaveLength(55)
  expect(inputSrj.connections).toHaveLength(68)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(inputSrj),
    { cacheProvider: null },
  )
  solver.solve()
  // Core commits the remaining copper only when the entire phase succeeds.
  expect(solver.failed).toBeTrue()
  expect(solver.error).toContain(
    "Pipeline9 primary high-density routing failed",
  )

  const connections = [...preloadedConnections, ...inputSrj.connections]
  const referenceSrj = { ...inputSrj, connections }
  const svg = getBugReportSnapshotSvg({
    inputSrj: referenceSrj,
    srjWithPointPairs: referenceSrj,
    routedTraces: [],
  })
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">H616 eight-layer DDR · ${preloadedConnections.length}/${connections.length} nets connected</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
