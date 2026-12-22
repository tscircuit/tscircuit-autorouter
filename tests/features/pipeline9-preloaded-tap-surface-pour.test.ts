import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import { preloadedTap } from "tests/fixtures/preloaded-tap"

test("the tap grid cannot ignore a pour on the signal layer", () => {
  const input = preloadedTap()
  input.obstacles.push({
    type: "rect",
    layers: ["bottom"],
    isCopperPour: true,
    connectedTo: ["ground"],
    width: 8,
    height: 8,
    center: { x: 0, y: 0 },
  })
  expect(planPreloadedBranches(input)).toBeUndefined()
})
