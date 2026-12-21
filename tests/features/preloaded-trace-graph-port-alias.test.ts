import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { fixedBranch } from "tests/fixtures/fixed-branch"

test("a same-net pad cannot stand in for a different fixed terminal", (): void => {
  const input = fixedBranch(0)
  const end = input.traces![0].route.at(-1)!
  if (end.route_type !== "wire") throw new Error("Expected a wire endpoint")
  // The tap shares every electrical alias with the left pad.
  end.x = 6
  end.y = 2
  expect(planPreloadedBranches(input)).toBeUndefined()
})
