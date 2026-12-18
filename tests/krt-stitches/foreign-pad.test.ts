import { expect, test } from "bun:test"
import { KrtAutoroutingPipelineSolver } from "lib/testing/KrtAutoroutingPipelineSolver"
import { krtForeignPadSrj } from "../fixtures/krtForeignPadSrj"

test("rejects a legacy short stitch that crosses a foreign pad", () => {
  const solver = new KrtAutoroutingPipelineSolver(krtForeignPadSrj, {
    krtOptions: { clearance: 0.1 },
  })

  expect(() => solver.solve()).toThrow(/Unsafe KRT stitch.*accidental contact/)
  expect(solver.failed).toBe(true)
  expect(() => solver.getOutputSimplifiedPcbTraces()).toThrow()
})
