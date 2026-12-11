import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"

/**
 * How far (mm) a route's copper reaches into the clearance of pads of other
 * nets: the largest shortfall over its wires and vias, 0 when it clears them
 * all. A through via is tested against pads on every layer.
 */
export function getPipeline9PadClearanceDeficit({
  route,
  obstacles,
  connMap,
  traceClearance,
  viaToPadClearance,
  layerCount,
  allowBlindAndBuriedVias,
}: {
  route: HighDensityRoute
  /** Obstacles near the route; far ones only cost time. */
  obstacles: readonly Obstacle[]
  connMap: ConnectivityMap
  traceClearance: number
  viaToPadClearance: number
  layerCount: number
  allowBlindAndBuriedVias: boolean
}): number {
  const routeName = route.rootConnectionName ?? route.connectionName
  const netId = connMap.getNetConnectedToId(routeName) ?? routeName
  let deficit = 0
  for (const obstacle of obstacles) {
    const isSameNet = obstacle.connectedTo.some(
      (id) => (connMap.getNetConnectedToId(id) ?? id) === netId,
    )
    if (isSameNet) continue
    const obstacleZ =
      obstacle.zLayers ??
      obstacle.layers.map((layer) => mapLayerNameToZ(layer, layerCount))
    for (let pointIndex = 1; pointIndex < route.route.length; pointIndex++) {
      const start = route.route[pointIndex - 1]!
      const end = route.route[pointIndex]!
      if (start.toNextSegmentType === "through_obstacle") continue
      const isVia = start.z !== end.z
      const spansObstacle = isVia
        ? !allowBlindAndBuriedVias ||
          obstacleZ.some(
            (z) =>
              z >= Math.min(start.z, end.z) && z <= Math.max(start.z, end.z),
          )
        : obstacleZ.includes(start.z)
      if (!spansObstacle) continue
      const reach = isVia
        ? route.viaDiameter / 2 + viaToPadClearance
        : (start.traceThickness ?? route.traceThickness) / 2 + traceClearance
      const distance = getSegmentToObstacleDistance({ start, end, obstacle })
      deficit = Math.max(deficit, reach - distance)
    }
  }
  return deficit
}
