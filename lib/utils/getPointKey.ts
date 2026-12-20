import { ConnectionPoint, PointKey } from "lib/types"
import { getConnectionPointLayers } from "./connection-point-utils"

/**
 * Generates a unique string key for a ConnectionPoint,
 * prioritizing pointId if available, otherwise using coordinates and layer(s).
 */
export function getPointKey(connectionPoint: ConnectionPoint): PointKey {
  if (connectionPoint.pointId) {
    return connectionPoint.pointId
  }

  const layerKey = [...getConnectionPointLayers(connectionPoint)]
    .sort()
    .join("-")

  const formatCoord = (value: number) => {
    const formatted = value.toFixed(4)
    return formatted === "-0.0000" ? "0.0000" : formatted
  }

  // Using toFixed(4) for precision in coordinate-based keys
  return `${formatCoord(connectionPoint.x)},${formatCoord(connectionPoint.y)},${layerKey}`
}
