import {
  type TraceSimplificationSolver,
  VertexShortcutPathSolver,
} from "@tscircuit/trace-simplification-solver"
import type { HighDensityRoute } from "lib/types/high-density-types"

type CleanupConfig = ConstructorParameters<typeof TraceSimplificationSolver>[0]

const doublesBack = (points: HighDensityRoute["route"]): boolean => {
  let previousDx = 0
  let previousDy = 0
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x
    const dy = points[i].y - points[i - 1].y
    // Both ends of a removed via may still be present at the same XY.
    if (dx === 0 && dy === 0) continue
    if (dx * previousDx + dy * previousDy < 0) return true
    previousDx = dx
    previousDy = dy
  }
  return false
}

/** Via removal preserves route order and can leave a turn back over the old crossing. */
export const straightenFlattenedDetours = ({
  routes,
  config,
}: {
  routes: HighDensityRoute[]
  config: CleanupConfig
}): HighDensityRoute[] => {
  let result = routes
  for (const [index, route] of routes.entries()) {
    if (!config.hdRoutes[index].vias.length || route.vias.length) continue
    if (route.jumpers?.length || !doublesBack(route.route)) continue

    const solver = new VertexShortcutPathSolver({
      obstacles: [...config.obstacles],
      outline: config.outline?.slice(),
      connMap: config.connMap,
      colorMap: config.colorMap,
      minTraceToHoleEdgeClearance: config.minTraceToHoleEdgeClearance,
      minBoardEdgeClearance: config.minBoardEdgeClearance,
      inputRoute: {
        ...route,
        // A point inheriting the route width is not a width transition.
        route: route.route.map((point) => ({
          ...point,
          traceThickness: point.traceThickness ?? route.traceThickness,
        })),
      },
      otherHdRoutes: [
        ...(config.otherHdRoutes ?? []),
        ...result.filter((_, i) => i !== index),
      ],
      useTraceWidthAwareClearance: true,
    })
    solver.solve()
    if (!solver.solved) continue
    const path = solver.simplifiedRoute.route
    if (path.length >= route.route.length || doublesBack(path)) continue
    if (result === routes) result = [...routes]
    result[index] = { ...route, route: path }
  }
  return result
}
