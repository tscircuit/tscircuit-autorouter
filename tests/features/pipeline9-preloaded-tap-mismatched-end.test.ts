import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { preloadedTap } from "tests/fixtures/preloaded-tap"

test("port names alone cannot turn an incomplete trace into a completed branch", () => {
  const input = preloadedTap()
  input.connections[0]!.pointsToConnect[1]!.x += 0.5
  expect(planPreloadedBranches(input)).toBeUndefined()
})
