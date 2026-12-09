import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type {
  CapacityMeshNode,
  CapacityMeshNodeId,
  SimpleRouteJson,
} from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { createTracePassageSampler } from "./createTracePassageSampler"
import { createViaSiteSampler } from "./createViaSiteSampler"
import { splitNarrowNodesBySingleViaLength } from "./splitNarrowNodesBySingleViaLength"
import { splitNodesAlongFixedCopper } from "./splitNodesAlongFixedCopper"

/**
 * Shapes the mesh around immutable copper so the pathing graph cannot plan
 * through it.
 *
 * A multi-layer node narrower than two vias is cut into pieces that hold one
 * via each, and any multi-layer node into pieces that are either open to
 * through vias or covered by copper. A piece where copper and pads together
 * leave no via centre stays whole: the pathing graph prices its vias by the
 * sites left (setRegionViaAreaFractions), and a plan that still puts a via
 * there splits it by layer (splitNodesWithoutThroughViaSite).
 *
 * A single-layer node is cut along the band that the copper on its layer
 * keeps other nets out of. A piece inside that band, or one where the band
 * and the pads together leave no room for a trace, is removed, so ports on
 * its two sides are no longer joined. A band piece that an immutable wire
 * itself runs through stays, because the wire is attached to the mesh there,
 * and is reported in `blockedNodeIds`.
 *
 * Every piece remembers the node it was cut from (`_uncutNode`), and a node
 * joined back from its pieces (`_isRejoinedCut`) is not cut again.
 */
export function cutNodesAlongFixedCopper({
  nodes,
  srj,
  connMap,
  traceWidth,
  viaDiameter,
}: {
  nodes: CapacityMeshNode[]
  srj: SimpleRouteJson
  connMap: ConnectivityMap
  traceWidth: number
  viaDiameter: number
}): { nodes: CapacityMeshNode[]; blockedNodeIds: Set<CapacityMeshNodeId> } {
  const sampleViaSites = createViaSiteSampler({ srj, connMap, viaDiameter })
  const sampleTracePassage = createTracePassageSampler({
    srj,
    connMap,
    traceWidth,
    viaDiameter,
  })
  const cutNodes = nodes.flatMap((node): CapacityMeshNode[] => {
    if (node._isRejoinedCut) return [node]
    const pieces = splitNodesAlongFixedCopper({
      nodes: splitNarrowNodesBySingleViaLength({
        nodes: [node],
        viaPitch:
          viaDiameter +
          (srj.minTraceToPadEdgeClearance ??
            srj.defaultObstacleMargin ??
            RELAXED_DRC_OPTIONS.traceClearance),
      }),
      sampleNode: (piece) =>
        piece.availableZ.length === 1
          ? sampleTracePassage(piece)
          : sampleViaSites(piece),
      // Copper bands leave strips well under one via wide.
      minPieceSize: viaDiameter / 2,
    })
    if (pieces.length === 1) return pieces
    return pieces.map(
      (piece): CapacityMeshNode => ({
        ...piece,
        _uncutNode: node._uncutNode ?? node,
      }),
    )
  })
  const keptNodes: CapacityMeshNode[] = []
  const blockedNodeIds = new Set<CapacityMeshNodeId>()
  for (const node of cutNodes) {
    const passage = sampleTracePassage(node)
    if (!passage || passage.hasTracePassage) {
      keptNodes.push(node)
      continue
    }
    if (!passage.containsFixedWire) continue
    blockedNodeIds.add(node.capacityMeshNodeId)
    keptNodes.push(node)
  }
  return { nodes: keptNodes, blockedNodeIds }
}
