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
    const viaConnectionNames = (node.portPointsInPairs ?? [])
      .filter(([entry, exit]) => entry.z !== exit.z)
      .map(([entry]) => entry.rootConnectionName ?? entry.connectionName)
    // The via land also blocks the traces other nets pass through with.
    const netIds = new Set(
      (node.portPointsInPairs ?? []).map(([entry]) => {
        const name = entry.rootConnectionName ?? entry.connectionName
        return pipeline.connMap.getNetConnectedToId(name) ?? name
      }),
    )
    if (viaConnectionNames.length === 0 || netIds.size < 2) continue
    capacityNode._connectedTo = [viaConnectionNames[0]!]
    reservedNodeCount++
  }
  return reservedNodeCount > 0
}
