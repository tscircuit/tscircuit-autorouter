import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver } from "lib"
import type { SimpleRouteJson } from "lib/types"
import input from "./input.json" with { type: "json" }

test("an impossible terminal fanout limit cannot silently retain uncoupled routes", () => {
  const srj = structuredClone(input) as SimpleRouteJson
  srj.differentialPairs![0]!.maxUncoupledLength = 0.1
  const solver = new AutoroutingPipelineSolver(srj, { cacheProvider: null })
  expect(() => solver.solve()).toThrow("insufficient coupled length")
})
