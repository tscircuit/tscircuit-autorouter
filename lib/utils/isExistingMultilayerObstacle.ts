import type { Obstacle } from "lib/types"

/** Copper that can already carry a route between layers without drilling a via. */
export const isExistingMultilayerObstacle = (obstacle: Obstacle): boolean => {
  if (obstacle.representsFutureVia) return false
  if (obstacle.__zLayers && obstacle.__zLayers.length > 0) {
    return new Set(obstacle.__zLayers).size > 1
  }
  return new Set(obstacle.layers ?? []).size > 1
}
