import { expect, test } from "bun:test"
import { GrowShrinkHighDensityIntraNodeSolver } from "lib/solvers/HyperHighDensitySolver/GrowShrinkHighDensityIntraNodeSolver"
import { emptyVisualization, makeNode } from "./test-helpers"

/** Make the solver's current growth attempt fail on its next step. */
function forceFailure(solver: GrowShrinkHighDensityIntraNodeSolver): void {
  solver.activeSubSolver = {
    failed: false,
    solved: false,
    error: null,
    solvedRoutes: [],
    step() {
      this.failed = true
      this.error = `forced failure at ${solver.scaleFactor}x`
    },
    visualize: emptyVisualization,
  } as any
  solver.step()
}

test("GrowShrinkHighDensityIntraNodeSolver that keeps its physical geometry stops widening a node with room for every via", () => {
  // One connection in a 1 mm node: wider bounds add no room the node lacks.
  const solver = new GrowShrinkHighDensityIntraNodeSolver({
    nodeWithPortPoints: makeNode(),
    preservePhysicalGeometry: true,
  })

  forceFailure(solver)
  expect(solver.failed).toBe(false)
  expect(solver.scaleFactor).toBe(2)

  // The grid is at its finest here. A 4x attempt would search it again.
  forceFailure(solver)
  expect(solver.failed).toBe(true)
  expect(solver.growthAttempts).toBe(1)
  expect(solver.failedSolvers.length).toBe(2)
  expect(solver.error).toContain("resizing to 2x")
})
