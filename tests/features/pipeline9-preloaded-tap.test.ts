import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { preloadedTap } from "tests/fixtures/preloaded-tap"

test("a branch can reach a fixed through via from the other surface", () => {
  const input = preloadedTap()
  const before = structuredClone(input)
  const plan = planPreloadedBranches(input)
  expect(plan).toBeDefined()
  let step = plan!.next()
  while (!step.done) step = plan!.next()
  expect(step.value?.routes).toHaveLength(1)
  const branch = step.value!.routes[0]!
  expect(branch.vias).toEqual([])
  expect(branch.route.at(-1)).toMatchObject({ x: 0, y: 0, z: 3 })
  expect(input).toEqual(before)
})
