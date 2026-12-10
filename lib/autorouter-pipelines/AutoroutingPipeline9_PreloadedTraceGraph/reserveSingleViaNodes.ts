import { assertDefined } from "lib/solvers/PortPointPathingSolver/hgportpointpathingsolver/assertDefined"
import type { CapacityMeshNode, CapacityMeshNodeId } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import type { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "./AutoroutingPipelineSolver9_PreloadedTraceGraph"

/**
 * A node too small for two vias can change layers for one net only, and
 * that via's land then fills the node on every layer. Reserve each such
 * node the plan changes layer in and gives to several nets for the first
 * net that changes layer there. Returns whether any node was reserved.
 */
export function reserveSingleViaNodes(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
  {
    nodesWithPortPoints,
  }: { nodesWithPortPoints: readonly NodeWithPortPoints[] },
): boolean {
  const viaPitch =
    pipeline.viaDiameter +
    (pipeline.originalSrj.minTraceToPadEdgeClearance ??
      pipeline.originalSrj.defaultObstacleMargin ??
      RELAXED_DRC_OPTIONS.traceClearance)
  const capacityNodeById = new Map<CapacityMeshNodeId, CapacityMeshNode>(
    pipeline.capacityNodes!.map((node) => [node.capacityMeshNodeId, node]),
  )
  let reservedNodeCount = 0
  for (const node of nodesWithPortPoints) {
    const capacityNode = capacityNodeById.get(node.capacityMeshNodeId)
    // The plan was built on these capacity nodes, one pathing region each.
    assertDefined(
      capacityNode,
      `Planned node "${node.capacityMeshNodeId}" is missing from the capacity mesh`,
    )
    if (capacityNode._connectedTo !== undefined) continue
    if (Math.hypot(node.width, node.height) >= viaPitch) continue
    const pairNetIds = (node.portPointsInPairs ?? []).map(([entry]) => {
      const name = entry.rootConnectionName ?? entry.connectionName
      return pipeline.connMap.getNetConnectedToId(name) ?? name
    })
    const viaNetIds = pairNetIds.filter((_, index) => {
      const [entry, exit] = node.portPointsInPairs![index]!
      return entry.z !== exit.z
    })
    // The via land also blocks the traces other nets pass through with.
    if (viaNetIds.length === 0 || new Set(pairNetIds).size < 2) continue
    // Preloaded copper plans under its net, a route under its connection:
    // name the owner by a member of its net, which the pathing graph resolves.
    const [owner] = pipeline.connMap.getIdsConnectedToNet(viaNetIds[0]!)
    assertDefined(owner, `Net "${viaNetIds[0]}" has no members to reserve for`)
    capacityNode._connectedTo = [owner]
    reservedNodeCount++
  }
  return reservedNodeCount > 0
}
