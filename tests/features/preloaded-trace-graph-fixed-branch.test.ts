import { expect, test } from "bun:test"
import { PreloadedTraceGraphSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/PreloadedTraceGraphSolver"
import { fixedBranch } from "tests/fixtures/fixed-branch"

test("a branch can start at either end of an already routed connection", (): void => {
  const input = fixedBranch(0)
  const fixed = structuredClone(input.traces)
  const graph = new PreloadedTraceGraphSolver({
    srj: input,
    bgaEscapeBoard: { inputSrj: input },
    sharedEdgeSegments: [],
  })
  graph.solve()
  expect(graph.error).toBeNull()
  expect(graph.solved).toBe(true)
  expect(input.traces).toEqual(fixed)
  const routes = graph.completedBoardPlan?.routes
  expect(routes).toHaveLength(1)
  expect(routes?.[0].rootConnectionName).toBe("branch")
  expect(routes?.[0].route).toEqual([
    { x: 6, y: 0, z: 0 },
    { x: 6, y: 2, z: 0 },
  ])
})
