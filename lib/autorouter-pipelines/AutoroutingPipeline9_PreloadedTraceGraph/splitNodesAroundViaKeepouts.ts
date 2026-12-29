import type { CapacityMeshNode, Obstacle } from "lib/types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"

export interface SplitNodesAroundViaKeepoutsParams {
  nodes: CapacityMeshNode[]
  viaKeepoutObstacles: readonly Obstacle[]
  viaDiameter: number
  layerCount: number
  allowBlindAndBuriedVias?: boolean
}

type NodeBounds = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

type PreparedKeepoutZone = {
  bounds: NodeBounds
  blockedZs: Set<number>
}

const VIA_KEEPOUT_CLEARANCE_EPSILON = 1e-3
const MIN_OVERLAP_DIMENSION = 1e-4
const MIN_EXTERIOR_STRIP_DIMENSION = 1e-2

function getInteriorLayerSpans({
  availableZ,
  blockedZs,
  allowBlindAndBuriedVias,
}: {
  availableZ: readonly number[]
  blockedZs: ReadonlySet<number>
  allowBlindAndBuriedVias: boolean
}): number[][] {
  if (!allowBlindAndBuriedVias) {
    return availableZ.map((z) => [z])
  }

  const sortedZs = [...availableZ].sort((a, b) => a - b)
  const spans: number[][] = []
  let activeUnblockedSpan: number[] = []

  for (const z of sortedZs) {
    if (blockedZs.has(z)) {
      if (activeUnblockedSpan.length > 0) {
        spans.push(activeUnblockedSpan)
        activeUnblockedSpan = []
      }
      spans.push([z])
      continue
    }

    const previousZ = activeUnblockedSpan.at(-1)
    if (
      previousZ !== undefined &&
      Array.from(
        { length: z - previousZ - 1 },
        (_, offset) => previousZ + offset + 1,
      ).some((betweenZ) => blockedZs.has(betweenZ))
    ) {
      spans.push(activeUnblockedSpan)
      activeUnblockedSpan = [z]
      continue
    }

    activeUnblockedSpan.push(z)
  }

  if (activeUnblockedSpan.length > 0) {
    spans.push(activeUnblockedSpan)
  }

  return spans
}

function createNodePiece({
  sourceNode,
  bounds,
  availableZ,
  suffix,
}: {
  sourceNode: CapacityMeshNode
  bounds: NodeBounds
  availableZ: readonly number[]
  suffix: string
}): CapacityMeshNode {
  return {
    ...sourceNode,
    capacityMeshNodeId: `${sourceNode.capacityMeshNodeId}_${suffix}`,
    center: {
      x: (bounds.minX + bounds.maxX) / 2,
      y: (bounds.minY + bounds.maxY) / 2,
    },
    width: bounds.maxX - bounds.minX,
    height: bounds.maxY - bounds.minY,
    layer: `z${availableZ.join(",")}`,
    availableZ: [...availableZ],
    _adjacentNodeIds: undefined,
  }
}

/**
 * Splits multi-layer capacity mesh nodes around `isViaKeepout` obstacles so
 * port-point pathing and high-density routing can route same-layer traces
 * through the keepout without placing vias whose copper overlaps it.
 */
export function splitNodesAroundViaKeepouts({
  nodes,
  viaKeepoutObstacles,
  viaDiameter,
  layerCount,
  allowBlindAndBuriedVias = false,
}: SplitNodesAroundViaKeepoutsParams): CapacityMeshNode[] {
  if (viaKeepoutObstacles.length === 0) {
    return nodes
  }

  const viaExclusionExpand = viaDiameter / 2 + VIA_KEEPOUT_CLEARANCE_EPSILON
  const preparedZones: PreparedKeepoutZone[] = []

  for (const keepout of viaKeepoutObstacles) {
    const rawZs =
      keepout.__zLayers && keepout.__zLayers.length > 0
        ? keepout.__zLayers
        : keepout.zLayers && keepout.zLayers.length > 0
          ? keepout.zLayers
          : keepout.layers.map((layer) => mapLayerNameToZ(layer, layerCount))
    const validZs = rawZs.filter((z) => z >= 0 && z < layerCount)
    if (validZs.length === 0) continue

    preparedZones.push({
      bounds: {
        minX: keepout.center.x - keepout.width / 2 - viaExclusionExpand,
        maxX: keepout.center.x + keepout.width / 2 + viaExclusionExpand,
        minY: keepout.center.y - keepout.height / 2 - viaExclusionExpand,
        maxY: keepout.center.y + keepout.height / 2 + viaExclusionExpand,
      },
      blockedZs: new Set(validZs),
    })
  }

  if (preparedZones.length === 0) {
    return nodes
  }

  let currentNodes = nodes
  let didSplitAnyNode = false

  for (const [zoneIndex, zone] of preparedZones.entries()) {
    const nextNodes: CapacityMeshNode[] = []

    for (const node of currentNodes) {
      if (
        node.availableZ.length < 2 ||
        node._containsTarget ||
        node._containsObstacle ||
        node._isVirtualOffboard
      ) {
        nextNodes.push(node)
        continue
      }

      if (allowBlindAndBuriedVias) {
        const minNodeZ = Math.min(...node.availableZ)
        const maxNodeZ = Math.max(...node.availableZ)
        const intersectsKeepoutSpan = [...zone.blockedZs].some(
          (blockedZ) => blockedZ >= minNodeZ && blockedZ <= maxNodeZ,
        )
        if (!intersectsKeepoutSpan) {
          nextNodes.push(node)
          continue
        }
      }

      const nodeMinX = node.center.x - node.width / 2
      const nodeMaxX = node.center.x + node.width / 2
      const nodeMinY = node.center.y - node.height / 2
      const nodeMaxY = node.center.y + node.height / 2

      const rawCutMinX = Math.max(nodeMinX, zone.bounds.minX)
      const rawCutMaxX = Math.min(nodeMaxX, zone.bounds.maxX)
      const rawCutMinY = Math.max(nodeMinY, zone.bounds.minY)
      const rawCutMaxY = Math.min(nodeMaxY, zone.bounds.maxY)

      if (
        rawCutMaxX - rawCutMinX <= MIN_OVERLAP_DIMENSION ||
        rawCutMaxY - rawCutMinY <= MIN_OVERLAP_DIMENSION
      ) {
        nextNodes.push(node)
        continue
      }

      const interiorSpans = getInteriorLayerSpans({
        availableZ: node.availableZ,
        blockedZs: zone.blockedZs,
        allowBlindAndBuriedVias,
      })
      if (
        interiorSpans.length === 1 &&
        interiorSpans[0]!.length === node.availableZ.length
      ) {
        nextNodes.push(node)
        continue
      }

      didSplitAnyNode = true
      const cutMinX =
        rawCutMinX - nodeMinX <= MIN_EXTERIOR_STRIP_DIMENSION
          ? nodeMinX
          : rawCutMinX
      const cutMaxX =
        nodeMaxX - rawCutMaxX <= MIN_EXTERIOR_STRIP_DIMENSION
          ? nodeMaxX
          : rawCutMaxX
      const cutMinY =
        rawCutMinY - nodeMinY <= MIN_EXTERIOR_STRIP_DIMENSION
          ? nodeMinY
          : rawCutMinY
      const cutMaxY =
        nodeMaxY - rawCutMaxY <= MIN_EXTERIOR_STRIP_DIMENSION
          ? nodeMaxY
          : rawCutMaxY

      if (cutMinX > nodeMinX) {
        nextNodes.push(
          createNodePiece({
            sourceNode: node,
            bounds: {
              minX: nodeMinX,
              maxX: cutMinX,
              minY: nodeMinY,
              maxY: nodeMaxY,
            },
            availableZ: node.availableZ,
            suffix: `vk${zoneIndex}_left`,
          }),
        )
      }
      if (cutMaxX < nodeMaxX) {
        nextNodes.push(
          createNodePiece({
            sourceNode: node,
            bounds: {
              minX: cutMaxX,
              maxX: nodeMaxX,
              minY: nodeMinY,
              maxY: nodeMaxY,
            },
            availableZ: node.availableZ,
            suffix: `vk${zoneIndex}_right`,
          }),
        )
      }
      if (cutMinY > nodeMinY) {
        nextNodes.push(
          createNodePiece({
            sourceNode: node,
            bounds: {
              minX: cutMinX,
              maxX: cutMaxX,
              minY: nodeMinY,
              maxY: cutMinY,
            },
            availableZ: node.availableZ,
            suffix: `vk${zoneIndex}_bottom`,
          }),
        )
      }
      if (cutMaxY < nodeMaxY) {
        nextNodes.push(
          createNodePiece({
            sourceNode: node,
            bounds: {
              minX: cutMinX,
              maxX: cutMaxX,
              minY: cutMaxY,
              maxY: nodeMaxY,
            },
            availableZ: node.availableZ,
            suffix: `vk${zoneIndex}_top`,
          }),
        )
      }

      const interiorBounds: NodeBounds = {
        minX: cutMinX,
        maxX: cutMaxX,
        minY: cutMinY,
        maxY: cutMaxY,
      }
      for (const span of interiorSpans) {
        nextNodes.push(
          createNodePiece({
            sourceNode: node,
            bounds: interiorBounds,
            availableZ: span,
            suffix: `vk${zoneIndex}_z${span.join("_")}`,
          }),
        )
      }
    }

    currentNodes = nextNodes
  }

  return didSplitAnyNode ? currentNodes : nodes
}
