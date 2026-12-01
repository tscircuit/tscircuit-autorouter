import { type Bounds, getBoundsFromPoints } from "@tscircuit/math-utils"
import type { HighDensityRoute } from "lib/types/high-density-types"

/** `bounds` grown by `margin` mm on every side. */
export function getPipeline9GrownBounds({
  bounds,
  margin,
}: {
  bounds: Bounds
  margin: number
}): Bounds {
  return {
    minX: bounds.minX - margin,
    maxX: bounds.maxX + margin,
    minY: bounds.minY - margin,
    maxY: bounds.maxY + margin,
  }
}

/** Bounding box of a route's points, grown by `margin` mm on every side. */
export function getPipeline9RouteBounds({
  route,
  margin,
}: {
  route: HighDensityRoute
  margin: number
}): Bounds {
  const bounds = getBoundsFromPoints(route.route)
  if (!bounds) {
    throw new Error(`Route "${route.connectionName}" has no points`)
  }
  return getPipeline9GrownBounds({ bounds, margin })
}
