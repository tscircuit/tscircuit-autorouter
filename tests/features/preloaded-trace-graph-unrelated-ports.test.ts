import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { fixedBranch } from "tests/fixtures/fixed-branch"

test("port IDs alone cannot turn a partial trace into a completed edge", (): void => {
  const input = fixedBranch(3)
  expect(planPreloadedBranches(input)).toBeUndefined()
})
