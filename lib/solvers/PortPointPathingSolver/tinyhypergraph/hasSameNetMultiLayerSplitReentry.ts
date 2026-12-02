import type { TinyHyperGraphSolver } from "tiny-hypergraph/lib/index"
import type { TinyRegionMetadata } from "./buildSerializedTinyGraph"

const checkRegionSegmentsForSameNetReentry = (
  solvedTinySolver: TinyHyperGraphSolver,
  context: {
    originalRegionId: string
    segments: readonly [number, number, number][]
    layerByNodeAndNet: Map<string, number>
  },
): boolean => {
  const { portZ } = solvedTinySolver.topology
  const { routeNet } = solvedTinySolver.problem
  for (const [routeId, fromPortId, toPortId] of context.segments) {
    const layerZ = portZ[fromPortId]!
    if (layerZ !== portZ[toPortId]) continue
    const netKey = `${context.originalRegionId}\0${routeNet[routeId]!}`
    const existingLayer = context.layerByNodeAndNet.get(netKey)
    if (existingLayer !== undefined && existingLayer !== layerZ) {
      return true
    }
    context.layerByNodeAndNet.set(netKey, layerZ)
  }
  return false
}

/**
 * Checks whether a split-graph candidate routes the same electrical net across
 * multiple single-layer slices of one `CapacityMeshNode`, which downstream
 * intra-node point grouping would collapse back into an implicit via.
 */
export const hasSameNetMultiLayerSplitReentry = (
  solvedTinySolver: TinyHyperGraphSolver,
  splitRegionIds: ReadonlySet<string>,
): boolean => {
  const regionMetadataList = (solvedTinySolver.topology.regionMetadata ??
    []) as TinyRegionMetadata[]
  const regionSegments = solvedTinySolver.state.regionSegments
  const layerByNodeAndNet = new Map<string, number>()

  for (
    let regionIndex = 0;
    regionIndex < regionSegments.length;
    regionIndex++
  ) {
    const originalRegionId = regionMetadataList[regionIndex]?.capacityMeshNodeId
    if (!originalRegionId || !splitRegionIds.has(originalRegionId)) continue
    const hasReentry = checkRegionSegmentsForSameNetReentry(solvedTinySolver, {
      originalRegionId,
      segments: regionSegments[regionIndex] ?? [],
      layerByNodeAndNet,
    })
    if (hasReentry) return true
  }
  return false
}
