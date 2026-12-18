import { pointToSegmentDistance } from "@tscircuit/math-utils"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { CapacityMeshNode, Obstacle, SimpleRouteJson } from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import { createObstacleIndex } from "./createObstacleIndex"
import { createPreloadedCopperIndex } from "./createPreloadedCopperLookup"
import { COPPER_SAMPLE_SPACING, getOddSampleCount } from "./getOddSampleCount"

/** Candidate through-via centres on a regular grid over one mesh node. */
export type ViaSiteSamples = {
  columns: number
  rows: number
  /**
   * Indexed `column * rows + row`, from the node's minimum X and Y. True
   * where a through via centred on the sample clears all immutable copper.
   */
  isClearOfCopper: boolean[]
  /** Some sample clears every pad as well as the immutable copper. */
  hasViaSite: boolean
}

type Point = { x: number; y: number }

/** Undefined when the node cannot hold a via or nothing constrains it. */
export type ViaSiteSampler = (
  node: CapacityMeshNode,
) => ViaSiteSamples | undefined

/**
 * Pads and immutable copper restrict where a through via fits, on whatever
 * layer they sit. The sampler reports which via centres of a node stay legal.
 * Coordinates are board-world mm (+X right, +Y up).
 */
export function createViaSiteSampler({
  srj,
  connMap,
  viaDiameter,
}: {
  srj: SimpleRouteJson
  connMap: ConnectivityMap
  viaDiameter: number
}): ViaSiteSampler {
  const traceClearance =
    srj.minTraceToPadEdgeClearance ??
    srj.defaultObstacleMargin ??
    RELAXED_DRC_OPTIONS.traceClearance
  const copperReach = viaDiameter / 2 + traceClearance
  const padReach =
    viaDiameter / 2 + (srj.minViaEdgeToPadEdgeClearance ?? traceClearance)
  const reach = Math.max(copperReach, padReach)
  const copper = createPreloadedCopperIndex({ srj, connMap, viaDiameter })
  // Pours acquire clearance openings around vias; their layers remain closed
  // to signal wires in the topology, but do not exclude through-via sites.
  const obstacles = createObstacleIndex(
    srj.obstacles.filter((obstacle) => !obstacle.isCopperPour),
  )
  const activeNetIds = new Set(
    srj.connections.map(
      (connection) =>
        connMap.getNetConnectedToId(connection.name) ?? connection.name,
    ),
  )

  return (node): ViaSiteSamples | undefined => {
    if (
      srj.allowBlindAndBuriedVias ||
      node.availableZ.length < 2 ||
      node._containsTarget ||
      node._containsObstacle ||
      node._isVirtualOffboard
    ) {
      return undefined
    }
    const minX = node.center.x - node.width / 2
    const minY = node.center.y - node.height / 2
    const maxX = minX + node.width
    const maxY = minY + node.height
    const nearbyObstacles =
      obstacles?.search(
        minX - reach,
        minY - reach,
        maxX + reach,
        maxY + reach,
      ) ?? []
    const fixedCopper = (
      copper?.search(minX - reach, minY - reach, maxX + reach, maxY + reach) ??
      []
    ).filter(({ route }) => route.isFixed === true)
    // This cell already contains a connected layer transition. Reusing that
    // barrel does not require clearance for a second drill beside it.
    const hasOwnedBarrel = fixedCopper.some((primitive): boolean => {
      if (primitive.kind !== "via") return false
      if (primitive.radius < viaDiameter / 2 - 1e-9) return false
      const netId =
        primitive.route.rootConnectionName ?? primitive.route.connectionName
      if (!activeNetIds.has(netId)) return false
      const point = primitive.start
      if (
        point.x < minX - 1e-9 ||
        point.x > maxX + 1e-9 ||
        point.y < minY - 1e-9 ||
        point.y > maxY + 1e-9
      ) {
        return false
      }
      if (
        !node.availableZ.every(
          (z) => z >= primitive.minZ && z <= primitive.maxZ,
        )
      ) {
        return false
      }
      const reservedReach =
        primitive.radius + srj.minTraceWidth / 2 + traceClearance
      return [
        { x: minX, y: minY },
        { x: minX, y: maxY },
        { x: maxX, y: minY },
        { x: maxX, y: maxY },
      ].every(
        (corner) =>
          Math.hypot(corner.x - point.x, corner.y - point.y) <
          reservedReach - 1e-9,
      )
    })
    if (hasOwnedBarrel) return undefined

    if (nearbyObstacles.length === 0 && fixedCopper.length === 0) {
      return undefined
    }

    const columns = getOddSampleCount(node.width, COPPER_SAMPLE_SPACING)
    const rows = getOddSampleCount(node.height, COPPER_SAMPLE_SPACING)
    const isClearOfCopper: boolean[] = []
    let hasViaSite = false
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < rows; row++) {
        const sample = {
          x: minX + ((column + 0.5) * node.width) / columns,
          y: minY + ((row + 0.5) * node.height) / rows,
        }
        const isClear = isViaClearOfCopper({
          point: sample,
          fixedCopper,
          copperReach,
        })
        isClearOfCopper.push(isClear)
        hasViaSite ||=
          isClear &&
          isViaClearOfPads({ point: sample, nearbyObstacles, padReach })
      }
    }
    return { columns, rows, isClearOfCopper, hasViaSite }
  }
}

/** A via centred on the point keeps its clearance to every copper segment. */
function isViaClearOfCopper({
  point,
  fixedCopper,
  copperReach,
}: {
  point: Point
  fixedCopper: Array<{ start: Point; end: Point; radius: number }>
  copperReach: number
}): boolean {
  return !fixedCopper.some(
    ({ start, end, radius }) =>
      pointToSegmentDistance(point, start, end) < radius + copperReach - 1e-9,
  )
}

/** A via centred on the point keeps its clearance to every pad. */
function isViaClearOfPads({
  point,
  nearbyObstacles,
  padReach,
}: {
  point: Point
  nearbyObstacles: Obstacle[]
  padReach: number
}): boolean {
  return !nearbyObstacles.some(
    (obstacle) =>
      getSegmentToObstacleDistance({ start: point, end: point, obstacle }) <
      padReach - 1e-9,
  )
}
