import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { createPreloadedCopperIndex } from "./createPreloadedCopperLookup"
import { isRectCoveredByCapsules } from "./isRectCoveredByCapsules"

export function splitNodesWithoutThroughViaSite({
  nodes,
  layerChangeNodeIds,
  srj,
  connMap,
  viaDiameter,
}: {
  nodes: CapacityMeshNode[]
  layerChangeNodeIds: ReadonlySet<string>
  srj: SimpleRouteJson
  connMap: ConnectivityMap
  viaDiameter: number
}): CapacityMeshNode[] {
  if (
    layerChangeNodeIds.size === 0 ||
    srj.allowBlindAndBuriedVias ||
    !srj.traces?.some((trace) => trace.isFixed)
  ) {
    return nodes
  }
  const copper = createPreloadedCopperIndex({ srj, connMap, viaDiameter })
  if (!copper) return nodes
  const activeNets = new Set(
    srj.connections.map(
      ({ name }) => connMap.getNetConnectedToId(name) ?? name,
    ),
  )
  const viaRadius = viaDiameter / 2
  const wireClearance =
    srj.minTraceToPadEdgeClearance ?? srj.defaultObstacleMargin ?? 0
  const viaClearance = srj.minPadEdgeToPadEdgeClearance ?? wireClearance

  const isCovered = (node: CapacityMeshNode): boolean => {
    const reach = viaRadius + Math.max(wireClearance, viaClearance)
    if (
      node.availableZ.length < 2 ||
      node._containsTarget ||
      node._containsObstacle ||
      node._isVirtualOffboard
    )
      return false

    const { x, y } = node.center
    const halfWidth = node.width / 2
    const halfHeight = node.height / 2
    const nearby = copper.search(
      x - halfWidth - reach,
      y - halfHeight - reach,
      x + halfWidth + reach,
      y + halfHeight + reach,
    )
    const corners = [
      { x: x - halfWidth, y: y - halfHeight },
      { x: x + halfWidth, y: y - halfHeight },
      { x: x - halfWidth, y: y + halfHeight },
      { x: x + halfWidth, y: y + halfHeight },
    ]
    // A through barrel occupies surface layers even when its logical
    // transition only uses inner layers. Pads on those surfaces still block it.
    const nearbyPads = srj.allowViaInPad
      ? []
      : srj.obstacles.filter((obstacle): boolean => {
          const obstacleRadius = Math.hypot(obstacle.width, obstacle.height) / 2
          return (
            Math.abs(obstacle.center.x - x) <=
              halfWidth + obstacleRadius + reach &&
            Math.abs(obstacle.center.y - y) <=
              halfHeight + obstacleRadius + reach
          )
        })
    if (
      nearbyPads.some((obstacle): boolean => {
        const belongsToActiveNet = obstacle.connectedTo.some((id) =>
          activeNets.has(connMap.getNetConnectedToId(id) ?? id),
        )
        const padReach =
          viaRadius +
          (belongsToActiveNet
            ? 0
            : (srj.minViaEdgeToPadEdgeClearance ?? viaClearance))
        return corners.every(
          (corner): boolean =>
            getSegmentToObstacleDistance({
              start: corner,
              end: corner,
              obstacle,
            }) <
            padReach - 1e-9,
        )
      })
    )
      return true
    const capsules = nearby
      .filter(
        ({ route }) =>
          route.isFixed &&
          !activeNets.has(route.rootConnectionName ?? route.connectionName),
      )
      .map(({ start, end, radius, kind }) => ({
        start,
        end,
        radius:
          radius + viaRadius + (kind === "via" ? viaClearance : wireClearance),
      }))
    // Several pads can jointly leave no via site even when each pad leaves
    // part of the cell clear. Inscribed pad capsules are conservative: their
    // union never blocks a point outside the actual pad clearance envelope.
    for (const obstacle of nearbyPads) {
      const belongsToActiveNet = obstacle.connectedTo.some((id) =>
        activeNets.has(connMap.getNetConnectedToId(id) ?? id),
      )
      const padReach =
        viaRadius +
        (belongsToActiveNet
          ? 0
          : (srj.minViaEdgeToPadEdgeClearance ?? viaClearance))
      const isCircle = obstacle.shape === "circle"
      const halfSegment = isCircle
        ? 0
        : Math.abs(obstacle.width - obstacle.height) / 2
      const angle =
        (((obstacle.ccwRotationDegrees ?? 0) +
          (obstacle.height > obstacle.width ? 90 : 0)) *
          Math.PI) /
        180
      const dx = halfSegment * Math.cos(angle)
      const dy = halfSegment * Math.sin(angle)
      capsules.push({
        start: { x: obstacle.center.x - dx, y: obstacle.center.y - dy },
        end: { x: obstacle.center.x + dx, y: obstacle.center.y + dy },
        radius:
          (isCircle
            ? obstacle.width
            : Math.min(obstacle.width, obstacle.height)) /
            2 +
          padReach,
      })
    }
    return isRectCoveredByCapsules(
      {
        minX: x - halfWidth,
        maxX: x + halfWidth,
        minY: y - halfHeight,
        maxY: y + halfHeight,
      },
      capsules,
    )
  }
  const plannedViaNodes = nodes.filter((node) =>
    layerChangeNodeIds.has(node.capacityMeshNodeId),
  )
  if (!plannedViaNodes.some(isCovered)) {
    return nodes
  }
  const refined = nodes.flatMap((node): CapacityMeshNode[] => {
    if (!isCovered(node)) return [node]
    return node.availableZ.map((z) => ({
      ...node,
      capacityMeshNodeId: `${node.capacityMeshNodeId}_no_via_z${z}`,
      layer: `z${z}`,
      availableZ: [z],
    }))
  })
  return refined.length === nodes.length ? nodes : refined
}
