import { expect, test } from "bun:test"
import { optimizeWholeRouteDdr3Benchmark } from "tests/fixtures/optimizeWholeRouteDdr3Benchmark"
import {
  expectWholeRouteDdr3BenchmarkSnapshot,
  runWholeRouteDdr3Benchmark,
} from "tests/fixtures/runWholeRouteDdr3Benchmark"

test("routes Allwinner H3 to DDR3 (K51) with Bus Lanes and Pipeline 9", async (): Promise<void> => {
  const routing = await runWholeRouteDdr3Benchmark("allwinner-h3-k51", {
    optimizeVias: true,
  })
  expect(routing.inputSrj.connections).toHaveLength(51)
  expect(routing.inputSrj.differentialPairs).toHaveLength(2)
  const optimized = optimizeWholeRouteDdr3Benchmark(routing)
  expect(optimized.optimizedViaCount).toBeLessThan(optimized.originalViaCount)
  await expectWholeRouteDdr3BenchmarkSnapshot(
    optimized.routing,
    import.meta.path,
  )
})
