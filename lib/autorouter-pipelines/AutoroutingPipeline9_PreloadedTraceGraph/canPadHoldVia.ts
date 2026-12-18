import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { Obstacle } from "lib/types"

/** Positions and sizes closer than this, in mm, are the same. */
const VIA_IN_PAD_EPSILON = 1e-6

export type CanPadHoldViaParams = {
  pad: Obstacle
  obstacles: Obstacle[]
  connMap: ConnectivityMap
  viaDiameter: number
  viaToPadClearance: number
}

/** The net of an obstacle, or undefined for copper that belongs to none. */
function getObstacleNetId(
  obstacle: Obstacle,
  connMap: ConnectivityMap,
): string | undefined {
  const [connectedId] = obstacle.connectedTo
  if (connectedId === undefined) return undefined
  return connMap.getNetConnectedToId(connectedId)
}

/**
 * True when a through via drilled at the centre of `pad` stays inside the pad
 * and keeps the via-to-pad clearance from every pad and keepout of another
 * net, on any layer (a passive on the far side under a ball, for example).
 */
export function canPadHoldVia({
  pad,
  obstacles,
  connMap,
  viaDiameter,
  viaToPadClearance,
}: CanPadHoldViaParams): boolean {
  const viaReach = viaDiameter / 2 + viaToPadClearance
  // The via land must not grow the pad.
  if (Math.min(pad.width, pad.height) < viaDiameter - VIA_IN_PAD_EPSILON)
    return false
  const padNetId = getObstacleNetId(pad, connMap)
  return !obstacles.some((obstacle) => {
    if (
      obstacle === pad ||
      // A crossed reference pour has an antipad around the drilled barrel.
      (obstacle.isCopperPour &&
        !obstacle.layers.some((layer) => pad.layers.includes(layer))) ||
      (padNetId !== undefined &&
        getObstacleNetId(obstacle, connMap) === padNetId)
    )
      return false
    const dx = Math.max(
      Math.abs(obstacle.center.x - pad.center.x) - obstacle.width / 2,
      0,
    )
    const dy = Math.max(
      Math.abs(obstacle.center.y - pad.center.y) - obstacle.height / 2,
      0,
    )
    return Math.hypot(dx, dy) < viaReach - VIA_IN_PAD_EPSILON
  })
}
