import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"

// The same handoff as h616-eight-layer-ddr-handoff, before Core added a via
// land for each via-in-pad terminal: the router gets only `allowViaInPad`.
test("H616 signals and power find no path when via-in-pad terminals have no via land", async (): Promise<void> => {
  const fixtureUrl = new URL(
    "../fixtures/assets/h616-eight-layer-ddr-handoff-without-via-lands.srj.json.gz",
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
  expect(inputSrj.allowViaInPad).toBeTrue()
  expect(preloadedConnections).toHaveLength(55)
  expect(inputSrj.connections).toHaveLength(68)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(inputSrj),
    { cacheProvider: null, strictFixedCopperClearance: true },
  )
  solver.solve()
  expect(solver.solved).toBeFalse()
  expect(solver.error).toMatch(
    /^No path for .+ after allowing movable routes to be rerouted$/,
  )

  const connections = [...preloadedConnections, ...inputSrj.connections]
  const snapshotInput = {
    inputSrj: { ...inputSrj, connections },
    srjWithPointPairs: { ...inputSrj, connections },
    routedTraces: [],
  }
  const svg = getBugReportSnapshotSvg(snapshotInput)
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">H616 eight-layer DDR · ${preloadedConnections.length}/${connections.length} nets connected · no path</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
