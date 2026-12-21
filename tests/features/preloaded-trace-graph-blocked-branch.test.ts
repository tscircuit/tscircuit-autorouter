import { expect, test } from "bun:test"
import { PreloadedTraceGraphSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/PreloadedTraceGraphSolver"
import { fixedBranch } from "tests/fixtures/fixed-branch"

test("a fixed lane cannot stand in for an unreachable branch", (): void => {
  const input = fixedBranch(0)
  input.obstacles.push({
    type: "rect",
    layers: ["top", "bottom"],
    center: { x: 3, y: 1 },
    width: 8,
    height: 0.4,
    connectedTo: [],
  })
  const graph = new PreloadedTraceGraphSolver({
    srj: input,
    bgaEscapeBoard: { inputSrj: input },
    sharedEdgeSegments: [],
  })
  graph.solve()
  expect(graph.failed).toBe(true)
  expect(graph.completedBoardPlan).toBeUndefined()
  expect(graph.error).toContain("Could not complete all branches")
})
