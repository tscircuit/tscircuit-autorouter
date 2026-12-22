import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { preloadedTap } from "tests/fixtures/preloaded-tap"

test("pads without a regular grid stay with the general router", () => {
  const input = preloadedTap()
  input.obstacles = input.obstacles.filter((pad) => pad.connectedTo.length)
  expect(planPreloadedBranches(input)).toBeUndefined()
})
