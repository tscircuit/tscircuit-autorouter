import { expect, test } from "bun:test"
import { SingleHighDensityRouteSolver } from "lib/solvers/HighDensitySolver/SingleHighDensityRouteSolver"

test("terminal clearance exceptions cannot snap a start outside the rectangle", (): void => {
  const bounds = { minX: 0.02, minY: 0.02, maxX: 1.98, maxY: 1.98 }
  for (const edge of [0.02, 1.98]) {
    for (const vertical of [true, false]) {
      const A = { x: vertical ? edge : 0.2, y: vertical ? 0.2 : edge, z: 0 }
      const B = { x: vertical ? edge : 1.8, y: vertical ? 1.8 : edge, z: 0 }
      const solver = new SingleHighDensityRouteSolver({
        connectionName: "signal", A, B, bounds, availableZ: [0],
        obstacleRoutes: [], minDistBetweenEnteringPoints: 0.05,
        hyperParameters: { CELL_SIZE_FACTOR: 2 },
      })
      solver.solve()
      expect(solver.solved).toBe(true)
      const route = solver.solvedPath!.route
      expect(route[0]).toEqual(A)
      expect(route.at(-1)).toEqual(B)
      for (const { x, y } of route) {
        expect(x >= bounds.minX && x <= bounds.maxX).toBe(true)
        expect(y >= bounds.minY && y <= bounds.maxY).toBe(true)
      }
    }
  }
})
