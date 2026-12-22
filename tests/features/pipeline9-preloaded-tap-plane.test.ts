import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { preloadedTap } from "tests/fixtures/preloaded-tap"

test("an inner plane permits a clock tap on a rectangular board", () => {
  const input = preloadedTap()
  input.outline = [
    { x: -4, y: -4 },
    { x: 4, y: -4 },
    { x: 4, y: 4 },
    { x: -4, y: 4 },
  ]
  input.obstacles.push({
    type: "rect",
    layers: ["inner1"],
    isCopperPour: true,
    connectedTo: ["ground"],
    width: 8,
    height: 8,
    center: { x: 0, y: 0 },
  })
  const before = structuredClone(input)
  const plan = planPreloadedBranches(input)!
  let step = plan.next()
  while (!step.done) step = plan.next()
  expect(step.value?.routes).toHaveLength(1)
  expect(step.value!.routes[0]!.route.every((p) => p.z === 3)).toBe(true)
  expect(input).toEqual(before)
})
