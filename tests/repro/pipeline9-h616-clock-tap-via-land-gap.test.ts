import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"

// An H616 DRAM clock ball (0.4 mm pad) holds a 0.35 mm via-in-pad land, which
// leaves a 0.025 mm gap around the land on the inner layers. The termination
// capacitor pad is 0.77 mm away.
test("H616 clock tap detours around the DRAM instead of leaving its via-in-pad land", async (): Promise<void> => {
  const fixtureUrl = new URL(
    "../fixtures/assets/h616-clock-tap-via-land-gap.srj.json.gz",
    import.meta.url,
  )
  const inputSrj = JSON.parse(
    new TextDecoder().decode(
      Bun.gunzipSync(await Bun.file(fixtureUrl).bytes()),
    ),
  ) as SimpleRouteJson
  expect(inputSrj.connections).toHaveLength(1)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(inputSrj),
    { cacheProvider: null },
  )
  solver.solve()
  expect(solver.solved).toBeTrue()

  const routedTraces = solver.getOutputSimplifiedPcbTraces()
  let tapLength = 0
  for (const trace of routedTraces) {
    for (let index = 1; index < trace.route.length; index++) {
      const previous = trace.route[index - 1]!
      const current = trace.route[index]!
      if (previous.route_type !== "wire" || current.route_type !== "wire") {
        continue
      }
      if (previous.layer !== current.layer) continue
      tapLength += Math.hypot(current.x - previous.x, current.y - previous.y)
    }
  }
  expect(tapLength).toBeGreaterThan(10)

  const svg = getBugReportSnapshotSvg({
    inputSrj,
    srjWithPointPairs: inputSrj,
    routedTraces,
  })
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">H616 clock tap · ${tapLength.toFixed(1)} mm</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
