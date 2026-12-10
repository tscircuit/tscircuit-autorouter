import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"
import { createPipeline9TestRuntime } from "../fixtures/createPipeline9TestRuntime"

// The last routing phase of the H616 eight-layer board, which routes when it
// is solved inline (pipeline9-h616-eight-layer-replan-keeps-plan). With solver
// workers the first port-point plan is not accepted at its improvement
// budget, so the phase gets a different plan and stops in route stitching.
test("H616 handoff stops in route stitching when it is solved with workers", async (): Promise<void> => {
  const fixtureUrl = new URL(
    "../fixtures/assets/h616-eight-layer-ddr-handoff-after-replans.srj.json.gz",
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
  const runtime = createPipeline9TestRuntime(4)
  try {
    await solver.solveAsync(runtime)
  } finally {
    await runtime.dispose()
  }
  // Core commits the remaining copper only when the entire phase succeeds.
  expect(solver.failed).toBeTrue()
  expect(solver.error).toContain(
    "Route stitching did not reach the PCB terminal layers",
  )

  const connections = [...preloadedConnections, ...inputSrj.connections]
  const referenceSrj = { ...inputSrj, connections }
  const svg = getBugReportSnapshotSvg({
    inputSrj: referenceSrj,
    srjWithPointPairs: referenceSrj,
    routedTraces: [],
  })
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">H616 eight-layer DDR with solver workers · ${preloadedConnections.length}/${connections.length} nets connected</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
