import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver } from "lib"
import type { SimpleRouteJson } from "lib/types"
import input from "./input.json" with { type: "json" }

test("reversed contact order explains the same-layer crossing", () => {
  const srj = structuredClone(input) as SimpleRouteJson
  for (const c of srj.connections) {
    const [a, b, end] = c.path!
    c.path = [b, a, end]
    const [first, second, last] = c.pointsToConnect
    c.pointsToConnect = [second, first, last]
  }
  const solver = new AutoroutingPipelineSolver(srj, { cacheProvider: null })
  expect(() => solver.solve()).toThrow("reversing both connector contact orders")
})
