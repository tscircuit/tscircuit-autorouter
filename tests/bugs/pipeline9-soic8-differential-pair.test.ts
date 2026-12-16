import { expect, test } from "bun:test"
import inputFixture from "../../fixtures/bug-reports/pipeline9-soic8-differential-pair/input.srj.json"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

const getTraceLength = (trace: SimplifiedPcbTrace): number => {
  const points = trace.route.filter(
    (point) => point.route_type === "wire" || point.route_type === "via",
  )
  return points.slice(1).reduce((length, point, index) => {
    const previous = points[index]!
    return length + Math.hypot(point.x - previous.x, point.y - previous.y)
  }, 0)
}

// Core's input for two SOIC-8 chips joined by one <differentialpair>.
// Length matching used to reject the rerouted pair's 1.25 mm gap, so the board got no copper.
test("Pipeline9 routes a differential pair between two SOIC-8 chips", async () => {
  const input = structuredClone(inputFixture) as SimpleRouteJson
  const pair = input.differentialPairs![0]!
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })

  solver.solve()
  expect(solver.solved).toBe(true)

  const routedTraces = solver.getOutputSimplifiedPcbTraces()
  expect(
    routedTraces.map(({ connection_name }) => connection_name).sort(),
  ).toEqual([...pair.connectionNames].sort())
  const [positive, negative] = pair.connectionNames.map((name) =>
    getTraceLength(
      routedTraces.find((trace) => trace.connection_name === name)!,
    ),
  )
  const skew = Math.abs(positive! - negative!)
  expect(skew).toBeLessThanOrEqual(pair.lengthTolerance)

  const diagram = getBugReportSnapshotSvg(
    {
      inputSrj: input,
      srjWithPointPairs: solver.srjWithPointPairs!,
      routedTraces,
    },
    { bounds: { minX: -14, maxX: 14, minY: -5, maxY: 6 } },
  )
  const label = `<text x="24" y="81" fill="#166534" font-family="Arial, sans-serif" font-size="18">USB pair routed, skew ${skew.toFixed(3)} mm / ${pair.lengthTolerance.toFixed(3)} mm limit</text>`
  await expect(diagram.replace("</svg>", `${label}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
    { tolerance: 0 },
  )
})
