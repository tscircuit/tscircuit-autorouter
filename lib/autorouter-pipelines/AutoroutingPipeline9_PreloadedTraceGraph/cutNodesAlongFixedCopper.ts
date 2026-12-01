import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type {
  CapacityMeshNode,
  CapacityMeshNodeId,
  SimpleRouteJson,
} from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { createTracePassageSampler } from "./createTracePassageSampler"
import { createViaSiteSampler } from "./createViaSiteSampler"
import { getNoViaLayerNodes } from "./getNoViaLayerNodes"
import { splitNarrowNodesBySingleViaLength } from "./splitNarrowNodesBySingleViaLength"
import { splitNodesAlongFixedCopper } from "./splitNodesAlongFixedCopper"

/**
 * Shapes the mesh around immutable copper so the pathing graph cannot plan
 * through it.
 *
 * A multi-layer node narrower than two vias is cut into pieces that hold one
 * via each, and any multi-layer node into pieces that are either open to
 * through vias or covered by copper. A piece where copper and pads together
 * leave no via centre becomes one node per layer.
 *
 * A single-layer node is cut along the band that the copper on its layer
 * keeps other nets out of. A piece inside that band, or one where the band
 * and the pads together leave no room for a trace, is removed, so ports on
 * its two sides are no longer joined. A band piece that an immutable wire
 * itself runs through stays, because the wire is attached to the mesh there,
 * and is reported in `blockedNodeIds`.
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
  const cutNodes = splitNodesAlongFixedCopper({
    nodes: splitNarrowNodesBySingleViaLength({
      nodes,
      viaPitch:
        viaDiameter +
        (srj.minTraceToPadEdgeClearance ??
          srj.defaultObstacleMargin ??
          RELAXED_DRC_OPTIONS.traceClearance),
    }),
    sampleNode: (node) =>
      node.availableZ.length === 1
        ? sampleTracePassage(node)
        : sampleViaSites(node),
    // Copper bands leave strips well under one via wide.
    minPieceSize: viaDiameter / 2,
  })
  // A piece that copper leaves open can still sit between pads that leave
  // no via centre. It carries traces on each layer but no layer change. Each
  // of its layers is then a single-layer node like any other, so it is cut
  // along the copper band of that layer too.
  const layerNodes = cutNodes.flatMap((node): CapacityMeshNode[] =>
    sampleViaSites(node)?.hasViaSite === false
      ? splitNodesAlongFixedCopper({
          nodes: getNoViaLayerNodes({ node, layers: node.availableZ }),
          sampleNode: sampleTracePassage,
          minPieceSize: viaDiameter / 2,
        })
      : [node],
  )
  const keptNodes: CapacityMeshNode[] = []
  const blockedNodeIds = new Set<CapacityMeshNodeId>()
  for (const node of layerNodes) {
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
