import type { Obstacle } from "lib/types/srj-types"
import type { Pipeline9Bounds } from "./pipeline9FixedRouteCopper"

/** True when the obstacle's rotated outline reaches into the bounds. */
export function doesObstacleOverlapPipeline9Bounds(
  obstacle: Obstacle,
  bounds: Pipeline9Bounds,
): boolean {
  const rotationRadians = ((obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rotationRadians))
  const sin = Math.abs(Math.sin(rotationRadians))
  const rotatedHalfWidth =
    (obstacle.width / 2) * cos + (obstacle.height / 2) * sin
  const rotatedHalfHeight =
    (obstacle.width / 2) * sin + (obstacle.height / 2) * cos
  return (
    obstacle.center.x - rotatedHalfWidth <= bounds.maxX &&
    obstacle.center.x + rotatedHalfWidth >= bounds.minX &&
    obstacle.center.y - rotatedHalfHeight <= bounds.maxY &&
    obstacle.center.y + rotatedHalfHeight >= bounds.minY
  )
}
