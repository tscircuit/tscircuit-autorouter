import { expect, test } from "bun:test"
import { optimizeWholeRouteDdr3Benchmark } from "tests/fixtures/optimizeWholeRouteDdr3Benchmark"
import {
  expectWholeRouteDdr3BenchmarkSnapshot,
  runWholeRouteDdr3Benchmark,
} from "tests/fixtures/runWholeRouteDdr3Benchmark"

test("routes Zynq-7020 to DDR3 (Full) with Bus Lanes and Pipeline 9", async (): Promise<void> => {
  const routing = await runWholeRouteDdr3Benchmark("zynq-7020-full", {
    optimizeVias: true,
  })
  expect(routing.inputSrj.connections).toHaveLength(45)
  expect(routing.inputSrj.differentialPairs).toHaveLength(2)
  const optimized = optimizeWholeRouteDdr3Benchmark(routing)
  expect(optimized.optimizedViaCount).toBeLessThan(optimized.originalViaCount)
  await expectWholeRouteDdr3BenchmarkSnapshot(
    optimized.routing,
    import.meta.path,
  )
})
