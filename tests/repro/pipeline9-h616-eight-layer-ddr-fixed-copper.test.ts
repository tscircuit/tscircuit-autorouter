import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"

test("routes H616 signals and power beside eight layers of completed DDR copper", async (): Promise<void> => {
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
    { cacheProvider: null, strictFixedCopperClearance: true },
  )
  solver.solve()
  expect(solver.error).toBeNull()
  expect(solver.solved).toBeTrue()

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

  // The board's own clearances, checked against the earlier copper as well.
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
  // Core drills a via-in-pad terminal after routing. Traces that end on a
  // pad's land on another layer (on top of a bottom pad, and two on a layer
  // under a top pad) read as open connections until then.
  expect(
    evaluateRelaxedDrc(snapshotInput).errors.map((error) => error.message),
  ).toEqual([
    "Trace [unnamed trace] is missing a connection to SMD pad unnamed port",
    "Trace [unnamed trace] is missing a connection to SMD pad unnamed port",
    "Trace [unnamed trace] is missing a connection to SMD pad unnamed port",
  ])
  const svg = getBugReportSnapshotSvg(snapshotInput, {
    showErrorLocations: true,
  })
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">H616 eight-layer DDR · ${routedNames.size}/${connections.length} nets connected</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
  )
})
