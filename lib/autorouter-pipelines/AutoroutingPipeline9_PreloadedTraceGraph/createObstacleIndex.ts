import { FlatbushIndex } from "lib/data-structures/FlatbushIndex"
import type { Obstacle } from "lib/types"

/**
 * Indexes obstacles by the square around the circle through their corners,
 * so a search finds a rotated pad as well. Undefined when there are no
 * obstacles: Flatbush cannot hold zero items.
 */
export function createObstacleIndex(
  obstacles: Obstacle[],
): FlatbushIndex<Obstacle> | undefined {
  if (obstacles.length === 0) return undefined
  const index = new FlatbushIndex<Obstacle>(obstacles.length)
  for (const obstacle of obstacles) {
    const extent = Math.hypot(obstacle.width, obstacle.height) / 2
    index.insert(
      obstacle,
      obstacle.center.x - extent,
      obstacle.center.y - extent,
      obstacle.center.x + extent,
      obstacle.center.y + extent,
    )
  }
  index.finish()
  return index
}
