import { expect, test } from "bun:test"
import { SingleHighDensityRouteStitchSolver3 } from "lib/solvers/RouteStitchingSolver/SingleHighDensityRouteStitchSolver3"
import type { HighDensityIntraNodeRoute } from "lib/types/high-density-types"

type RoutePoint = HighDensityIntraNodeRoute["route"][number]

function fragment(route: RoutePoint[]): HighDensityIntraNodeRoute {
  return {
    connectionName: "clock_section",
    traceThickness: 0.127,
    viaDiameter: 0.327,
    route,
    vias: [],
  }
}

test("a nearby inner-layer stub cannot replace a preloaded bottom-layer endpoint", (): void => {
  const solver = new SingleHighDensityRouteStitchSolver3({
    connectionName: "clock_section",
    start: { x: 10, y: 0, z: 7 },
    end: { x: 0, y: 0, z: 2 },
    isStitchSegmentClear: () => true,
    stitchClearanceMode: "require_clear",
    hdRoutes: [
      fragment([
        { x: 0.05, y: 0, z: 2 },
        { x: 9.98, y: 0, z: 2 },
      ]),
      fragment([
        { x: 9.98, y: 0, z: 2 },
        { x: 9.98, y: 0, z: 7 },
      ]),
      fragment([
        { x: 9.98, y: 0, z: 2 },
        { x: 10, y: 0, z: 2 },
      ]),
    ],
  })
  solver.solve()

  expect(solver.error).toBeNull()
  const route = solver.mergedHdRoute.route
  expect([route[0], route.at(-1)]).toContainEqual({ x: 0, y: 0, z: 2 })
  expect([route[0], route.at(-1)]).toContainEqual({ x: 10, y: 0, z: 7 })
})
