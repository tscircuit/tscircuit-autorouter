import type {
  CapacityMeshEdge,
  CapacityMeshNode,
  CapacityMeshNodeId,
} from "../../types/capacity-mesh-types"
import { areNodesBordering } from "../../utils/areNodesBordering"
import {
  getBoundsIntersection,
  getCapacityMeshNodeBounds,
} from "../TopologyPlanningSolver/capacity-node-geometry"

type CopperOwnerId = NonNullable<CapacityMeshNode["_connectedTo"]>[number]

function targetsShareCopperOwner({
  first,
  second,
  ownerIdsByArray,
}: {
  first: CapacityMeshNode
  second: CapacityMeshNode
  ownerIdsByArray: WeakMap<CopperOwnerId[], ReadonlySet<CopperOwnerId>>
}): boolean {
  if (
    first._targetConnectionName !== undefined &&
    first._targetConnectionName === second._targetConnectionName
  )
    return true

  const firstIds = first._connectedTo
  const secondIds = second._connectedTo
  if (!firstIds || !secondIds) return false
  const [queryIds, indexedIds] =
    firstIds.length <= secondIds.length
      ? [firstIds, secondIds]
      : [secondIds, firstIds]
  let indexedOwners = ownerIdsByArray.get(indexedIds)
  if (!indexedOwners) {
    indexedOwners = new Set(indexedIds)
    ownerIdsByArray.set(indexedIds, indexedOwners)
  }
  return queryIds.some((id) => indexedOwners.has(id))
}

/** Conductive target pieces may reach free space through physically adjacent
 * fixed copper of the same owner, even when that copper has no active trace
 * name. Shared-layer mesh edges and finite contacts still constrain access. */
export function getTargetNodesWithRoutingAccess({
  nodes,
  edges,
}: {
  nodes: CapacityMeshNode[]
  edges: CapacityMeshEdge[]
}): Set<CapacityMeshNodeId> {
  const nodeById = new Map(nodes.map((node) => [node.capacityMeshNodeId, node]))
  const ownerIdsByArray = new WeakMap<
    CopperOwnerId[],
    ReadonlySet<CopperOwnerId>
  >()
  const neighbors = new Map<CapacityMeshNodeId, CapacityMeshNode[]>()
  for (const node of nodes) neighbors.set(node.capacityMeshNodeId, [])
  for (const edge of edges) {
    const first = nodeById.get(edge.nodeIds[0])!
    const second = nodeById.get(edge.nodeIds[1])!
    if (first._containsTarget && second._containsTarget) {
      // Point contacts in the mesh cannot provide a physical exit between
      // target pieces. Check access without changing the shared routing mesh.
      const firstBounds = getCapacityMeshNodeBounds(first)
      const secondBounds = getCapacityMeshNodeBounds(second)
      const overlap = getBoundsIntersection(firstBounds, secondBounds)
      if (!areNodesBordering(first, second) && !overlap) continue
    }
    neighbors.get(first.capacityMeshNodeId)!.push(second)
    neighbors.get(second.capacityMeshNodeId)!.push(first)
  }

  const reachable = new Set<CapacityMeshNodeId>()
  const pending: CapacityMeshNode[] = []
  for (const node of nodes) {
    if (!node._containsTarget) continue
    const hasRoutingEdge = neighbors
      .get(node.capacityMeshNodeId)!
      .some(
        (neighbor) => !neighbor._containsObstacle && !neighbor._containsTarget,
      )
    if (!hasRoutingEdge) continue
    reachable.add(node.capacityMeshNodeId)
    pending.push(node)
  }
  while (pending.length) {
    const node = pending.pop()!
    for (const neighbor of neighbors.get(node.capacityMeshNodeId)!) {
      if (
        !neighbor._containsTarget ||
        !targetsShareCopperOwner({
          first: node,
          second: neighbor,
          ownerIdsByArray,
        }) ||
        reachable.has(neighbor.capacityMeshNodeId)
      )
        continue
      reachable.add(neighbor.capacityMeshNodeId)
      pending.push(neighbor)
    }
  }
  return reachable
}
