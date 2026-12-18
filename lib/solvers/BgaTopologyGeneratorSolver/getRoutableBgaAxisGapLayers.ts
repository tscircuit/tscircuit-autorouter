import type { Obstacle, SimpleRouteJson } from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import type { BgaGap, BgaGrid } from "./bga-grid"

const MAX_BGA_PAD_ASPECT_RATIO = 1.5
const TRACE_CHANNEL_EPSILON = 1e-6

const hasBgaPadAspectRatio = (obstacle: Obstacle): boolean => {
  const minDimension = Math.min(obstacle.width, obstacle.height)
  const maxDimension = Math.max(obstacle.width, obstacle.height)
  return (
    minDimension > 0 && maxDimension / minDimension <= MAX_BGA_PAD_ASPECT_RATIO
  )
}

const getGapAdjacentObstacles = (
  bgaGrid: BgaGrid,
  bgaGap: BgaGap,
): Obstacle[] => {
  const slotOffsets: ReadonlyArray<readonly [number, number]> =
    bgaGap.orientation === "horizontal"
      ? [
          [0, 0],
          [0, 1],
        ]
      : bgaGap.orientation === "vertical"
        ? [
            [0, 0],
            [1, 0],
          ]
        : [
            [0, 0],
            [1, 1],
          ]

  return slotOffsets.flatMap(([rowOffset, colOffset]) => {
    const adjacentSlot = bgaGrid.slots.get(
      `${bgaGap.row + rowOffset}:${bgaGap.col + colOffset}`,
    )
    return adjacentSlot?.obstacle ? [adjacentSlot.obstacle] : []
  })
}

const getAxisGapClearWidth = (
  bgaGrid: BgaGrid,
  bgaGap: BgaGap,
): number | null => {
  if (bgaGap.orientation === "diagonal" || !bgaGap.isBetweenTwoPads) {
    return null
  }
  const adjacentObstacles = getGapAdjacentObstacles(bgaGrid, bgaGap)
  if (adjacentObstacles.length !== 2) return null
  const [firstObstacle, secondObstacle] = adjacentObstacles as [
    Obstacle,
    Obstacle,
  ]
  if (bgaGap.orientation === "horizontal") {
    return (
      Math.abs(secondObstacle.center.x - firstObstacle.center.x) -
      (firstObstacle.width + secondObstacle.width) / 2
    )
  }
  return (
    Math.abs(secondObstacle.center.y - firstObstacle.center.y) -
    (firstObstacle.height + secondObstacle.height) / 2
  )
}

/**
 * Excludes adjacent BGA pad layers from inter-pad axis gap nodes when the
 * physical copper gap cannot fit `minTraceWidth + 2 * traceClearance`.
 */
export const getRoutableBgaAxisGapLayers = ({
  srj,
  bgaGrid,
  bgaGap,
  freeLayers,
  hasDiagonalGaps,
}: {
  srj: SimpleRouteJson
  bgaGrid: BgaGrid
  bgaGap: BgaGap
  freeLayers: number[]
  hasDiagonalGaps: boolean
}): number[] => {
  if (!hasDiagonalGaps) return freeLayers

  const traceClearance =
    srj.minTraceToPadEdgeClearance ??
    srj.defaultObstacleMargin ??
    RELAXED_DRC_OPTIONS.traceClearance
  const minimumTraceChannelWidth = srj.minTraceWidth + 2 * traceClearance
  const clearWidth = getAxisGapClearWidth(bgaGrid, bgaGap)

  if (
    clearWidth === null ||
    clearWidth + TRACE_CHANNEL_EPSILON >= minimumTraceChannelWidth
  ) {
    return freeLayers
  }

  const adjacentObstacles = getGapAdjacentObstacles(bgaGrid, bgaGap)
  if (!adjacentObstacles.every(hasBgaPadAspectRatio)) {
    return freeLayers
  }

  const adjacentPadLayers = new Set(
    adjacentObstacles.flatMap((obstacle) =>
      obstacle.layers.map((layerName) =>
        mapLayerNameToZ(layerName, srj.layerCount),
      ),
    ),
  )
  return freeLayers.filter((layer) => !adjacentPadLayers.has(layer))
}
