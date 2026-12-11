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

test("GrowShrinkHighDensityIntraNodeSolver that keeps its physical geometry keeps widening a node too narrow for every via", () => {
  // Three connections need 1.35 mm of via pitch across a 1 mm node.
  const node = makeNode()
  const solver = new GrowShrinkHighDensityIntraNodeSolver({
    nodeWithPortPoints: {
      ...node,
      portPoints: [
        ...node.portPoints,
        { connectionName: "b", x: 9.5, y: 20.2, z: 0 },
        { connectionName: "b", x: 10.5, y: 20.2, z: 0 },
        { connectionName: "c", x: 9.5, y: 19.8, z: 0 },
        { connectionName: "c", x: 10.5, y: 19.8, z: 0 },
      ],
    },
    preservePhysicalGeometry: true,
  })

  forceFailure(solver)
  forceFailure(solver)
  expect(solver.failed).toBe(false)
  expect(solver.scaleFactor).toBe(4)

  forceFailure(solver)
  expect(solver.failed).toBe(false)
  expect(solver.scaleFactor).toBe(8)

  forceFailure(solver)
  expect(solver.failed).toBe(true)
  expect(solver.growthAttempts).toBe(3)
  expect(solver.error).toContain("resizing to 8x")
})
