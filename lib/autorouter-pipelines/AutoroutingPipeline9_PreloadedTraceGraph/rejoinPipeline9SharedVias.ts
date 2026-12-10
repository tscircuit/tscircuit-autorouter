import type { HighDensityRoute } from "lib/types/high-density-types"

const SHARED_VIA_TOLERANCE = 1e-6

/**
 * Branches of one net can meet on a single via, which each route lists as
 * its own. Forces act on every copy separately and can leave the copies as
 * two overlapping vias. Put them back on one drill: the copy that moved the
 * farthest needed that room, so the other copies follow it. A route that
 * gained or lost a layer change has no copy to follow and stays as it is.
 */
export const rejoinPipeline9SharedVias = (
  previousRoutes: HighDensityRoute[],
  routes: HighDensityRoute[],
): HighDensityRoute[] => {
  const previousVias = previousRoutes.flatMap((route, routeIndex) => {
    if (route.vias.length !== routes[routeIndex]?.vias.length) return []
    return route.vias.map((via, viaIndex) => ({ via, routeIndex, viaIndex }))
  })
  return routes.map((route, routeIndex): HighDensityRoute => {
    if (previousRoutes[routeIndex]?.vias.length !== route.vias.length) {
      return route
    }
    let rejoinedRoute = route
    for (const [viaIndex, movedVia] of route.vias.entries()) {
      const previousVia = previousRoutes[routeIndex]?.vias[viaIndex]
      if (!previousVia) continue
      let leader = movedVia
      let leaderDistance = -1
      for (const copy of previousVias) {
        if (
          Math.hypot(copy.via.x - previousVia.x, copy.via.y - previousVia.y) >
          SHARED_VIA_TOLERANCE
        ) {
          continue
        }
        const movedCopy = routes[copy.routeIndex]?.vias[copy.viaIndex]
        if (!movedCopy) continue
        const distance = Math.hypot(
          movedCopy.x - copy.via.x,
          movedCopy.y - copy.via.y,
        )
        if (distance > leaderDistance) {
          leader = movedCopy
          leaderDistance = distance
        }
      }
      if (
        Math.hypot(leader.x - movedVia.x, leader.y - movedVia.y) <=
        SHARED_VIA_TOLERANCE
      ) {
        continue
      }
      rejoinedRoute = {
        ...rejoinedRoute,
        vias: rejoinedRoute.vias.map((via, index) => {
          if (index !== viaIndex) return via
          return { ...via, x: leader.x, y: leader.y }
        }),
        route: rejoinedRoute.route.map((point) => {
          if (
            Math.hypot(point.x - movedVia.x, point.y - movedVia.y) >
            SHARED_VIA_TOLERANCE
          ) {
            return point
          }
          return { ...point, x: leader.x, y: leader.y }
        }),
      }
    }
    return rejoinedRoute
  })
}
