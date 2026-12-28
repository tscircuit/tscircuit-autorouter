import { expect, test } from "bun:test"
import { SingleHighDensityRouteSolver } from "lib/solvers/HighDensitySolver/SingleHighDensityRouteSolver"

test("boundary roundoff preserves the grid snap along the terminal edge", (): void => {
  const maxY = 2.7499999999999996
  const solver = new SingleHighDensityRouteSolver({
    connectionName: "signal",
    bounds: { minX: 1.15, minY: -0.35, maxX: 2.4951, maxY },
    A: { x: 1.9725, y: maxY, z: 0 },
    B: { x: 1.25, y: maxY, z: 0 },
    availableZ: [0], obstacleRoutes: [], minDistBetweenEnteringPoints: 0.05,
    hyperParameters: { CELL_SIZE_FACTOR: 2 },
  })
  expect(solver.candidates.peek()?.x).toBeCloseTo(1.95, 10)
  expect(solver.candidates.peek()?.y).toBe(maxY)
})
