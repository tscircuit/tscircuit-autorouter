import { expect, test } from "bun:test"
import type { CircuitJson } from "circuit-json"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getDrcErrors } from "lib/testing/getDrcErrors"
import { convertToCircuitJson } from "lib/testing/utils/convertToCircuitJson"
import type { SimpleRouteJson } from "lib/types"

const fixtureDirectory =
  "../../fixtures/bug-reports/rp2350-dual-cm4-core-pipeline9-shorts/"

const readCompressedFixture = <T>(filename: string): T =>
  JSON.parse(
    gunzipSync(
      Uint8Array.from(
        readFileSync(
          new URL(`${fixtureDirectory}${filename}`, import.meta.url),
        ),
      ),
    ).toString("utf8"),
  ) as T

// Skipped until Pipeline9 routes this board without DRC errors. Today the
// solver reports success while the materialized routes contain physical shorts.
test.skip("Pipeline9 routes the dual RP2350 CM4 Core module without DRC errors", (): void => {
  const circuitJson = readCompressedFixture<CircuitJson>(
    "rp2350-dual-cm4-core-unrouted.circuit.json.gz",
  )
  const srj = readCompressedFixture<SimpleRouteJson>(
    "rp2350-dual-cm4-core.srj.json.gz",
  )

  expect(
    circuitJson.filter((element) => element.type === "source_component"),
  ).toHaveLength(97)
  expect(
    circuitJson.filter(
      (element) => element.type === "pcb_trace" || element.type === "pcb_via",
    ),
  ).toEqual([])
  expect(srj.layerCount).toBe(4)
  expect(srj.connections).toHaveLength(113)
  expect(srj.obstacles).toHaveLength(579)
  expect(srj.traces).toHaveLength(191)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(srj),
    { cacheProvider: null, effort: 1 },
  )
  solver.solve()

  expect(solver.error).toBeNull()
  expect(solver.failed).toBeFalse()
  expect(solver.solved).toBeTrue()
  if (!solver.srjWithPointPairs) {
    throw new Error("Pipeline9 did not produce point-pair SRJ")
  }

  const routedCircuitJson = convertToCircuitJson(
    solver.srjWithPointPairs,
    solver.getOutputSimplifiedPcbTraces(),
    { minTraceWidth: srj.minTraceWidth },
  )
  const { errors } = getDrcErrors(routedCircuitJson, {
    traceClearance: 0.1,
    viaClearance: 0.1,
  })

  expect(errors).toHaveLength(0)
})
