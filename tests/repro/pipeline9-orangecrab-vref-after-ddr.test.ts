import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import type { SimpleRouteJson } from "lib/types"

test("routes the OrangeCrab reference voltage after the DDR signals", async (): Promise<void> => {
  const srj: SimpleRouteJson = JSON.parse(
    gunzipSync(
      new Uint8Array(
        readFileSync(
          new URL(
            "../fixtures/assets/orangecrab-vref-after-ddr.srj.json.gz",
            import.meta.url,
          ),
        ),
      ),
    ).toString("utf8"),
  )
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    cacheProvider: null,
  })
  solver.solve()

  expect(solver.solved).toBeTrue()
  const routedTraces = solver.getOutputSimplifiedPcbTraces()
  const voltageReference = srj.connections[0]!
  const routedEndpoints = routedTraces
    .filter((trace) => trace.connection_name === voltageReference.name)
    .map(({ route }) => [route[0], route.at(-1)])
  for (const pair of solver.srjWithPointPairs!.connections) {
    const terminals = pair.pointsToConnect.map(({ x, y, layer }) =>
      expect.objectContaining({
        x: expect.closeTo(x, 6),
        y: expect.closeTo(y, 6),
        layer,
      }),
    )
    expect(routedEndpoints).toContainEqual(expect.arrayContaining(terminals))
  }
  await expect(
    getBugReportSnapshotSvg({
      inputSrj: srj,
      srjWithPointPairs: solver.srjWithPointPairs!,
      routedTraces,
      drcOptions: { traceClearance: srj.minTraceToPadEdgeClearance },
    }),
  ).toMatchSvgSnapshot(import.meta.path)
})
