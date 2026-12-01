import type { CapacityMeshNode } from "lib/types"

/**
 * One single-layer copy of `node` per layer in `layers`. Together they carry
 * traces on those layers but no layer change.
 */
export function getNoViaLayerNodes({
  node,
  layers,
}: {
  node: CapacityMeshNode
  layers: number[]
}): CapacityMeshNode[] {
  return layers.map(
    (z): CapacityMeshNode => ({
      ...node,
      capacityMeshNodeId: `${node.capacityMeshNodeId}_no_via_z${z}`,
      layer: `z${z}`,
      availableZ: [z],
    }),
  )
}
