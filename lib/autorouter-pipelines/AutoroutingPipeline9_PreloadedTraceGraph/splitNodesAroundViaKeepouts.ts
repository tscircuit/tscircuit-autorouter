import type { CapacityMeshNode, Obstacle } from "lib/types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"

const MIN_SLICE_SIZE = 1e-4
const BOUNDARY_EPSILON = 1e-6

const getKeepoutZs = (obstacle: Obstacle, layerCount: number): number[] => {
  if (obstacle.__zLayers && obstacle.__zLayers.length > 0) {
    return obstacle.__zLayers
  }
  if (obstacle.zLayers && obstacle.zLayers.length > 0) {
    return obstacle.zLayers
  }
  return obstacle.layers.map((layer) => mapLayerNameToZ(layer, layerCount))
}

const getSortedUniqueCoords = (coords: number[]): number[] => {
  const sorted = [...coords].sort((a, b) => a - b)
  const unique: number[] = []
  for (const value of sorted) {
    if (
      unique.length === 0 ||
      value - unique[unique.length - 1]! > MIN_SLICE_SIZE
    ) {
      unique.push(value)
    }
  }
  return unique
}

const splitAvailableZForKeepout = ({
  availableZ,
  keepoutZSet,
  allowBlindAndBuriedVias,
}: {
  availableZ: number[]
  keepoutZSet: ReadonlySet<number>
  allowBlindAndBuriedVias?: boolean
}): number[][] => {
  if (!allowBlindAndBuriedVias) {
    return availableZ.map((z) => [z])
  }

  const groups: number[][] = []
  let openSpan: number[] = []
  for (const z of [...availableZ].sort((a, b) => a - b)) {
    if (keepoutZSet.has(z)) {
      if (openSpan.length > 0) {
        groups.push(openSpan)
        openSpan = []
      }
      groups.push([z])
    } else {
      openSpan.push(z)
    }
  }
  if (openSpan.length > 0) {
    groups.push(openSpan)
  }
  return groups
}

/**
 * Cuts multi-layer capacity mesh nodes along via-only keepout exclusion boxes
 * (expanded by the via copper radius) and splits the interior pieces into
 * layer-isolated nodes so same-layer traces can pass through while vias cannot
 * be placed inside the keepout.
 */
export function splitNodesAroundViaKeepouts({
  nodes,
  viaKeepouts,
  viaDiameter,
  layerCount,
  allowBlindAndBuriedVias,
}: {
  nodes: CapacityMeshNode[]
  viaKeepouts: readonly Obstacle[]
  viaDiameter: number
  layerCount: number
  allowBlindAndBuriedVias?: boolean
}): CapacityMeshNode[] {
  if (viaKeepouts.length === 0) return nodes

  const reach = viaDiameter / 2 + BOUNDARY_EPSILON
  let workingNodes = nodes

  for (const [keepoutIndex, keepout] of viaKeepouts.entries()) {
    const keepoutZs = getKeepoutZs(keepout, layerCount)
    if (keepoutZs.length === 0) continue
    const keepoutZSet = new Set(keepoutZs)

    const exMinX = keepout.center.x - keepout.width / 2 - reach
    const exMaxX = keepout.center.x + keepout.width / 2 + reach
    const exMinY = keepout.center.y - keepout.height / 2 - reach
    const exMaxY = keepout.center.y + keepout.height / 2 + reach

    const nextNodes: CapacityMeshNode[] = []

    for (const node of workingNodes) {
      if (
        node.availableZ.length < 2 ||
        node._containsObstacle ||
        node._containsTarget ||
        node._isVirtualOffboard
      ) {
        nextNodes.push(node)
        continue
      }

      if (allowBlindAndBuriedVias) {
        const minZ = Math.min(...node.availableZ)
        const maxZ = Math.max(...node.availableZ)
        const blocksAnySpan = keepoutZs.some((z) => z >= minZ && z <= maxZ)
        if (!blocksAnySpan) {
          nextNodes.push(node)
          continue
        }
      }

      const nMinX = node.center.x - node.width / 2
      const nMaxX = node.center.x + node.width / 2
      const nMinY = node.center.y - node.height / 2
      const nMaxY = node.center.y + node.height / 2

      const oxMin = Math.max(nMinX, exMinX)
      const oxMax = Math.min(nMaxX, exMaxX)
      const oyMin = Math.max(nMinY, exMinY)
      const oyMax = Math.min(nMaxY, exMaxY)

      if (oxMax - oxMin <= MIN_SLICE_SIZE || oyMax - oyMin <= MIN_SLICE_SIZE) {
        nextNodes.push(node)
        continue
      }

      const xs = getSortedUniqueCoords([nMinX, oxMin, oxMax, nMaxX])
      const ys = getSortedUniqueCoords([nMinY, oyMin, oyMax, nMaxY])

      let pieceIndex = 0
      for (let xi = 0; xi < xs.length - 1; xi++) {
        const x0 = xs[xi]!
        const x1 = xs[xi + 1]!
        const pieceWidth = x1 - x0
        if (pieceWidth <= MIN_SLICE_SIZE) continue

        for (let yi = 0; yi < ys.length - 1; yi++) {
          const y0 = ys[yi]!
          const y1 = ys[yi + 1]!
          const pieceHeight = y1 - y0
          if (pieceHeight <= MIN_SLICE_SIZE) continue

          const cx = (x0 + x1) / 2
          const cy = (y0 + y1) / 2
          const isInterior =
            cx > exMinX && cx < exMaxX && cy > exMinY && cy < exMaxY

          if (!isInterior) {
            nextNodes.push({
              ...node,
              capacityMeshNodeId: `${node.capacityMeshNodeId}_vk${keepoutIndex}_${pieceIndex}`,
              center: { x: cx, y: cy },
              width: pieceWidth,
              height: pieceHeight,
            })
            pieceIndex++
            continue
          }

          const zGroups = splitAvailableZForKeepout({
            availableZ: node.availableZ,
            keepoutZSet,
            allowBlindAndBuriedVias,
          })
          for (const zGroup of zGroups) {
            nextNodes.push({
              ...node,
              capacityMeshNodeId: `${node.capacityMeshNodeId}_vk${keepoutIndex}_${pieceIndex}_z${zGroup.join("_")}`,
              layer: `z${zGroup.join(",")}`,
              availableZ: zGroup,
              center: { x: cx, y: cy },
              width: pieceWidth,
              height: pieceHeight,
            })
          }
          pieceIndex++
        }
      }
    }

    workingNodes = nextNodes
  }

  return workingNodes
}
