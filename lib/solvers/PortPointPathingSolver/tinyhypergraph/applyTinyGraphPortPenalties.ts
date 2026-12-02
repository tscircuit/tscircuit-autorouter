import type {
  LoadedTinyGraph,
  TinyPortMetadata,
} from "./buildSerializedTinyGraph"

export type TinyGraphPortPenaltySummary = {
  metadataPortPenaltyCount: number
  duplicatePortPenaltyCount: number
  crampedPortPenaltyCount: number
}

export const DUPLICATE_PORT_TRAVERSAL_PENALTY = 150

const cloneOrCreatePortPenaltyBuffer = (
  loaded: LoadedTinyGraph,
): Float64Array => {
  if (loaded.problem.portPenalty) {
    return new Float64Array(loaded.problem.portPenalty)
  }
  return new Float64Array(loaded.topology.portCount)
}

const getPositiveMetadataPenalty = (rawPenalty: unknown): number => {
  const numericPenalty = Number(rawPenalty)
  if (Number.isFinite(numericPenalty) && numericPenalty > 0) {
    return numericPenalty
  }
  return 0
}

const inspectLoadedMetadataPenalties = (
  loaded: LoadedTinyGraph,
  portMetadataList: readonly TinyPortMetadata[],
): { alreadyLoaded: boolean; count: number } => {
  let count = 0
  const existingPenalty = loaded.problem.portPenalty
  let alreadyLoaded = existingPenalty !== undefined
  for (let portId = 0; portId < loaded.topology.portCount; portId++) {
    const metadata = portMetadataList[portId]
    const penalty = getPositiveMetadataPenalty(
      metadata ? metadata.tinyHypergraphPortPenalty : 0,
    )
    if (penalty > 0) count++
    if (!existingPenalty || existingPenalty[portId] !== penalty) {
      alreadyLoaded = false
    }
  }
  return { alreadyLoaded, count }
}

export const applyMetadataPortPenalties = (loaded: LoadedTinyGraph): number => {
  if (loaded.problem.metadataPortPenaltiesApplied) return 0
  const portMetadataList = loaded.topology.portMetadata ?? []
  const initialCheck = inspectLoadedMetadataPenalties(loaded, portMetadataList)
  if (initialCheck.alreadyLoaded) {
    loaded.problem.metadataPortPenaltiesApplied = true
    return initialCheck.count
  }

  let metadataPortPenaltyCount = 0
  const portPenalty = cloneOrCreatePortPenaltyBuffer(loaded)
  for (let portId = 0; portId < loaded.topology.portCount; portId++) {
    const metadata = portMetadataList[portId]
    const penalty = getPositiveMetadataPenalty(
      metadata ? metadata.tinyHypergraphPortPenalty : 0,
    )
    if (penalty <= 0) continue
    portPenalty[portId] += penalty
    metadataPortPenaltyCount++
  }
  if (metadataPortPenaltyCount > 0) {
    loaded.problem.portPenalty = portPenalty
  }
  loaded.problem.metadataPortPenaltiesApplied = true
  return metadataPortPenaltyCount
}

/**
 * Applies serialized metadata port penalties plus duplicate-port and
 * cramped-edge traversal penalties onto a loaded `tiny-hypergraph` problem.
 */
export const applyTinyGraphPortPenalties = (
  loaded: LoadedTinyGraph,
  crampedPortTraversalPenalty: number,
): TinyGraphPortPenaltySummary => {
  const metadataPortPenaltyCount = applyMetadataPortPenalties(loaded)
  let duplicatePortPenaltyCount = 0
  let crampedPortPenaltyCount = 0
  const portPenalty = cloneOrCreatePortPenaltyBuffer(loaded)
  const portMetadataList = loaded.topology.portMetadata ?? []

  for (let portId = 0; portId < loaded.topology.portCount; portId++) {
    const metadata = portMetadataList[portId]
    if (!metadata) continue
    if (typeof metadata.duplicatedFromPortId === "string") {
      portPenalty[portId] += DUPLICATE_PORT_TRAVERSAL_PENALTY
      duplicatePortPenaltyCount++
    }
    if (metadata.cramped && crampedPortTraversalPenalty > 0) {
      portPenalty[portId] += crampedPortTraversalPenalty
      crampedPortPenaltyCount++
    }
  }
  if (duplicatePortPenaltyCount > 0 || crampedPortPenaltyCount > 0) {
    loaded.problem.portPenalty = portPenalty
  }

  return {
    metadataPortPenaltyCount,
    duplicatePortPenaltyCount,
    crampedPortPenaltyCount,
  }
}
