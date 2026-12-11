import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"
import { createPipeline9TestRuntime } from "../fixtures/createPipeline9TestRuntime"

// The last routing phase of the H616 eight-layer board, solved with workers.
// Two single-via cells are taken while it routes, so the plan is made again
// twice. Each new plan starts from the one before it, and each is accepted at
// its improvement budget as it is inline, so the phase routes.
test("routes the H616 handoff when it is solved with workers", async (): Promise<void> => {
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
  expect(solver.error).toBeNull()
  expect(solver.solved).toBeTrue()
  expect(solver.portPointPathingSolver!.seededRouteCount).toBeGreaterThan(0)

  const connections = [...preloadedConnections, ...inputSrj.connections]
  const routedTraces = solver.getOutputSimplifiedPcbTraces()
  const routedNames = new Set(
    [...inputSrj.traces!, ...routedTraces].map(
      (trace) => trace.connection_name,
    ),
  )
  expect(routedNames).toEqual(
    new Set(connections.map((connection) => connection.name)),
  )

  const snapshotInput = {
    inputSrj: { ...inputSrj, connections },
    srjWithPointPairs: {
      ...solver.srjWithPointPairs!,
      connections: [
        ...preloadedConnections,
        ...solver.srjWithPointPairs!.connections,
      ],
    },
    routedTraces,
    drcOptions: {
      traceClearance: inputSrj.minTraceToPadEdgeClearance,
      viaToPadClearance: inputSrj.minViaEdgeToPadEdgeClearance,
    },
  }
  expect(evaluateRelaxedDrc(snapshotInput).errors).toEqual([])
  const svg = getBugReportSnapshotSvg(snapshotInput, {
    showErrorLocations: true,
  })
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">H616 eight-layer DDR with solver workers · ${routedNames.size}/${connections.length} nets connected</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
