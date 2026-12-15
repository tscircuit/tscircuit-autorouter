import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { brotliDecompressSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

// The original scanner-full-board.simple-route.json from #2868. Brotli keeps
// the repeated connectedTo arrays intact without a 46 MB fixture.
test("Pipeline 9 exhausts port-point search on the six-layer scanner board", async (): Promise<void> => {
  const fixture = new URL(
    "../fixtures/assets/issue2868-scanner-full-board.srj.json.br",
    import.meta.url,
  )
  const input = brotliDecompressSync(await Bun.file(fixture).bytes()).toString(
    "utf8",
  )
  expect(createHash("sha256").update(input).digest("hex")).toBe(
    "471334fad7b86e550ad1e5b9aae796665957512c78d6cc58f58fd2f8f11d28ca",
  )
  const srj = JSON.parse(input) as SimpleRouteJson
  expect(srj.layerCount).toBe(6)
  expect(srj.connections).toHaveLength(684)
  expect(srj.obstacles).toHaveLength(3809)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    cacheProvider: null,
  })
  // Stop on a successful plan too, so downstream routing cannot mask a fix.
  while (
    !solver.failed &&
    !solver.solved &&
    !solver.portPointPathingSolver?.solved
  ) {
    solver.step()
  }

  expect(solver.getCurrentPhase()).toBe("portPointPathingSolver")
  expect(solver.failed).toBeTrue()
  expect(solver.error).toBe(
    "PreparedPortPointRoutingSolver ran out of iterations",
  )
  expect(solver.portPointPathingSolver?.failed).toBeTrue()
  expect(
    solver.portPointPathingSolver?.stats.greedyFinalRouteRemainingRouteCount,
  ).toBeGreaterThan(0)
})
