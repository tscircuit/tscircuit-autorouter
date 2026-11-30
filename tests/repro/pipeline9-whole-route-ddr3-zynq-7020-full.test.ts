import { expect, test } from "bun:test"
import {
  expectWholeRouteDdr3BenchmarkSnapshot,
  runWholeRouteDdr3Benchmark,
} from "tests/fixtures/runWholeRouteDdr3Benchmark"

test("routes Zynq-7020 to DDR3 (Full) with Bus Lanes and Pipeline 9", async (): Promise<void> => {
  const routing = await runWholeRouteDdr3Benchmark("zynq-7020-full")
  expect(routing.inputSrj.connections).toHaveLength(45)
  expect(routing.inputSrj.differentialPairs).toHaveLength(2)
  await expectWholeRouteDdr3BenchmarkSnapshot(routing, import.meta.path)
})
