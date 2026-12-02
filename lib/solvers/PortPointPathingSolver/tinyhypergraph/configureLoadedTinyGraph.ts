import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { NetId as SrjNetId } from "lib/types"
import {
  DUPLICATE_PORT_TRAVERSAL_PENALTY,
  type TinyGraphPortPenaltySummary,
  applyMetadataPortPenalties,
  applyTinyGraphPortPenalties,
} from "./applyTinyGraphPortPenalties"
import type {
  LoadedTinyGraph,
  RouteMetadata,
  TinyPortMetadata,
  TinyRegionMetadata,
} from "./buildSerializedTinyGraph"
import {
  type PreloadedTraceConnectionId,
  type PreloadedTraceConnectionMetadata,
  hasPreloadedTraceSectionMetadata,
} from "./serializePreloadedTraceAssignments"

export { DUPLICATE_PORT_TRAVERSAL_PENALTY }

type NormalizedLoadedTinyGraph = {
  loaded: LoadedTinyGraph
  routeMetadataList: readonly RouteMetadata[]
  regionMetadataList: readonly (TinyRegionMetadata & {
    _tinyTerminalNetId?: string
  })[]
  portMetadataList: readonly TinyPortMetadata[]
}

const normalizeLoadedTinyGraph = (
  loaded: LoadedTinyGraph,
): NormalizedLoadedTinyGraph => {
  return {
    loaded,
    routeMetadataList: loaded.problem.routeMetadata ?? [],
    regionMetadataList: loaded.topology.regionMetadata ?? [],
    portMetadataList: loaded.topology.portMetadata ?? [],
  }
}

const buildNetIndexById = (
  normalized: NormalizedLoadedTinyGraph,
): Map<SrjNetId, number> => {
  const netIndexById = new Map<SrjNetId, number>()
  const { routeNet } = normalized.loaded.problem
  for (let routeId = 0; routeId < routeNet.length; routeId++) {
    const routeMetadata = normalized.routeMetadataList[routeId]
    const netId = routeMetadata ? routeMetadata.mutuallyConnectedNetworkId : ""
    if (netId.length === 0) {
      throw new Error(`Tiny hypergraph route ${routeId} is missing a net ID`)
    }
    netIndexById.set(netId, routeNet[routeId]!)
  }
  return netIndexById
}

const assignTerminalRegionNetIds = (
  normalized: NormalizedLoadedTinyGraph,
  netIndexById: ReadonlyMap<SrjNetId, number>,
): void => {
  const { regionNetId } = normalized.loaded.problem
  normalized.regionMetadataList.forEach((metadata, regionIndex) => {
    const terminalNetId = metadata._tinyTerminalNetId
    if (typeof terminalNetId !== "string") return
    const netIndex = netIndexById.get(terminalNetId)
    if (netIndex !== undefined) {
      regionNetId[regionIndex] = netIndex
    }
  })
}

const resolvePortCopperReservation = (
  fixedNetIds: readonly SrjNetId[],
  netIndexById: ReadonlyMap<SrjNetId, number>,
): number => {
  // Multi-net crossings and nets absent from active routes block every net (-2).
  if (fixedNetIds.length !== 1) {
    return -2
  }
  const singleNetIndex = netIndexById.get(fixedNetIds[0]!)
  return singleNetIndex === undefined ? -2 : singleNetIndex
}

const assignPreloadedCopperPortReservations = (
  normalized: NormalizedLoadedTinyGraph,
  netIndexById: ReadonlyMap<SrjNetId, number>,
): void => {
  const { problem, topology } = normalized.loaded
  if (problem.portReservationNetId) return

  const reservedPorts = normalized.portMetadataList
    .map((metadata, portIndex) => ({
      portIndex,
      fixedNetIds: metadata._preloadedCopperNetIds,
    }))
    .filter((entry) => Boolean(entry.fixedNetIds?.length))
  if (reservedPorts.length === 0) return

  const portReservationNetId = new Int32Array(topology.portCount).fill(-1)
  for (const entry of reservedPorts) {
    portReservationNetId[entry.portIndex] = resolvePortCopperReservation(
      entry.fixedNetIds!,
      netIndexById,
    )
  }
  problem.portReservationNetId = portReservationNetId
}

const restorePreloadedTraceSectionMetadata = (
  normalized: NormalizedLoadedTinyGraph,
  serializedHyperGraph: SerializedHyperGraph,
): void => {
  const originalConnectionById = new Map<
    PreloadedTraceConnectionId,
    PreloadedTraceConnectionMetadata
  >()
  for (const connection of serializedHyperGraph.connections ?? []) {
    if (!hasPreloadedTraceSectionMetadata(connection)) continue
    originalConnectionById.set(connection.connectionId, connection)
  }

  for (const routeMetadata of normalized.routeMetadataList) {
    const originalConnection = originalConnectionById.get(
      routeMetadata.connectionId as PreloadedTraceConnectionId,
    )
    if (!originalConnection) continue
    routeMetadata.preloadedTraceSection =
      originalConnection.preloadedTraceSection
    routeMetadata.isFixed = originalConnection.isFixed
  }
}

const collectActiveEndpointRegionIds = (
  routeMetadataList: readonly RouteMetadata[],
): Set<string> => {
  const activeRoutes = routeMetadataList.filter(
    (routeMetadata) => !hasPreloadedTraceSectionMetadata(routeMetadata),
  )
  const regionIds = activeRoutes.flatMap((routeMetadata) =>
    [routeMetadata.startRegionId, routeMetadata.endRegionId].filter(
      (regionId): regionId is string => typeof regionId === "string",
    ),
  )
  return new Set(regionIds)
}

const hasExplicitNetId = (metadata: TinyRegionMetadata): boolean => {
  if (typeof metadata.netId === "number") {
    return true
  }
  return typeof metadata.NetId === "number"
}

const collectPreloadedEndpointRegionIds = (
  routeMetadataList: readonly RouteMetadata[],
): Array<string | undefined> => {
  const candidateRegionIds: Array<string | undefined> = []
  for (const routeMetadata of routeMetadataList) {
    if (!hasPreloadedTraceSectionMetadata(routeMetadata)) continue
    candidateRegionIds.push(
      routeMetadata.startRegionId,
      routeMetadata.endRegionId,
    )
  }
  return candidateRegionIds
}

const clearPreloadedEndpointRegionNetIds = (
  normalized: NormalizedLoadedTinyGraph,
): void => {
  const regionIndexBySerializedId = new Map<string, number>()
  normalized.regionMetadataList.forEach((metadata, regionIndex) => {
    if (typeof metadata.serializedRegionId === "string") {
      regionIndexBySerializedId.set(metadata.serializedRegionId, regionIndex)
    }
  })

  const activeEndpointRegionIds = collectActiveEndpointRegionIds(
    normalized.routeMetadataList,
  )
  const candidateRegionIds = collectPreloadedEndpointRegionIds(
    normalized.routeMetadataList,
  )

  for (const serializedRegionId of candidateRegionIds) {
    if (!serializedRegionId) continue
    if (activeEndpointRegionIds.has(serializedRegionId)) continue
    const regionIndex = regionIndexBySerializedId.get(serializedRegionId)
    if (regionIndex === undefined) continue
    const metadata = normalized.regionMetadataList[regionIndex]
    if (!metadata || !hasExplicitNetId(metadata)) {
      normalized.loaded.problem.regionNetId[regionIndex] = -1
    }
  }
}

const synchronizeLoadedGraphNetOwnership = (loaded: LoadedTinyGraph): void => {
  const normalized = normalizeLoadedTinyGraph(loaded)
  const netIndexById = buildNetIndexById(normalized)
  assignTerminalRegionNetIds(normalized, netIndexById)
  assignPreloadedCopperPortReservations(normalized, netIndexById)
  clearPreloadedEndpointRegionNetIds(normalized)
}

/**
 * Synchronizes terminal net ownership, preloaded copper port reservations, and
 * traversal penalties whenever `tiny-hypergraph` loads a serialized graph.
 */
export const configureLoadedTinyGraph = (
  loaded: LoadedTinyGraph,
  context: {
    serializedHyperGraph: SerializedHyperGraph
    crampedPortTraversalPenalty: number
  },
): TinyGraphPortPenaltySummary => {
  const normalized = normalizeLoadedTinyGraph(loaded)
  restorePreloadedTraceSectionMetadata(normalized, context.serializedHyperGraph)
  const penalties = applyTinyGraphPortPenalties(
    loaded,
    context.crampedPortTraversalPenalty,
  )
  synchronizeLoadedGraphNetOwnership(loaded)
  return penalties
}

/**
 * Re-applies net reservations and metadata port penalties onto instantiated
 * sub-solvers that bypass `loadHyperGraph` during section re-optimization.
 */
export const configureLoadedTinySolverStage = (
  loadedSolver: LoadedTinyGraph,
): void => {
  applyMetadataPortPenalties(loadedSolver)
  synchronizeLoadedGraphNetOwnership(loadedSolver)
}
