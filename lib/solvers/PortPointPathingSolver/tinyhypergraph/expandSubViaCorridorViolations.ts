import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { TinyHyperGraphSolver } from "tiny-hypergraph/lib/index"
import type {
  RouteMetadata,
  TinyPortMetadata,
  TinyRegionMetadata,
} from "./buildSerializedTinyGraph"
import { preservesActiveConnectionReachability } from "./preservesActiveConnectionReachability"
import { hasPreloadedTraceSectionMetadata } from "./serializePreloadedTraceAssignments"
import {
  collectPreloadedCrossLayerRegionIds,
  isPositiveViaPadDiameter,
  isSubViaDrillCoreRegion,
  shouldSplitSubViaRegion,
  splitSubViaMultiLayerRegions,
} from "./splitSubViaMultiLayerRegions"

export type SubViaCorridorViolationInput = {
  baseSerializedGraph: SerializedHyperGraph
  minViaPadDiameter: number | undefined
  solvedTinySolver: TinyHyperGraphSolver
  solveGraphStats?: Record<string, unknown>
  changedPreloadedRouteIds: ReadonlySet<number>
  alreadySplitRegionIds: ReadonlySet<string>
}

const hasGreedyTimeoutFallbackFlag = (
  stats: Record<string, unknown> | undefined,
): boolean => {
  if (!stats) return false
  // Normal multi-rip exploration sets acceptedBestSolutionOnTimeout after
  // settling a valid snapshot, whereas acceptedGreedyFinalRouteOnTimeout fires
  // only when the iteration cap expired before completing a single clean pass.
  return stats.acceptedGreedyFinalRouteOnTimeout === true
}

const hasConvergedWithoutGreedyTimeout = (
  input: SubViaCorridorViolationInput,
): boolean => {
  if (hasGreedyTimeoutFallbackFlag(input.solveGraphStats)) {
    return false
  }
  const solvedStats = input.solvedTinySolver.stats as
    | Record<string, unknown>
    | undefined
  return !hasGreedyTimeoutFallbackFlag(solvedStats)
}

const isIncludedActiveSegment = (
  solvedTinySolver: TinyHyperGraphSolver,
  context: {
    routeId: number
    changedPreloadedRouteIds: ReadonlySet<number>
  },
): boolean => {
  const routeMetadata = solvedTinySolver.problem.routeMetadata?.[
    context.routeId
  ] as RouteMetadata | undefined
  if (!hasPreloadedTraceSectionMetadata(routeMetadata)) {
    return true
  }
  return context.changedPreloadedRouteIds.has(context.routeId)
}

const isNonCrampedPortPair = (
  portMetadataList: readonly TinyPortMetadata[],
  pair: readonly [number, number],
): boolean => {
  const fromPort = portMetadataList[pair[0]]
  const toPort = portMetadataList[pair[1]]
  return fromPort?.cramped !== true && toPort?.cramped !== true
}

const regionHasNonCrampedActiveLayerTransition = (
  solvedTinySolver: TinyHyperGraphSolver,
  context: {
    segments: readonly [number, number, number][]
    changedPreloadedRouteIds: ReadonlySet<number>
  },
): boolean => {
  const { portZ } = solvedTinySolver.topology
  const portMetadataList = (solvedTinySolver.topology.portMetadata ??
    []) as TinyPortMetadata[]

  for (const [routeId, fromPortId, toPortId] of context.segments) {
    if (portZ[fromPortId] === portZ[toPortId]) continue
    if (!isNonCrampedPortPair(portMetadataList, [fromPortId, toPortId])) {
      continue
    }
    if (
      isIncludedActiveSegment(solvedTinySolver, {
        routeId,
        changedPreloadedRouteIds: context.changedPreloadedRouteIds,
      })
    ) {
      return true
    }
  }
  return false
}

const collectNonCrampedLayerChangeRegionIds = (
  solvedTinySolver: TinyHyperGraphSolver,
  changedPreloadedRouteIds: ReadonlySet<number>,
): Set<string> => {
  const transitionRegionIds = new Set<string>()
  const regionSegments = solvedTinySolver.state.regionSegments
  const regionMetadataList = (solvedTinySolver.topology.regionMetadata ??
    []) as TinyRegionMetadata[]

  for (
    let regionIndex = 0;
    regionIndex < regionSegments.length;
    regionIndex++
  ) {
    const segments = regionSegments[regionIndex] ?? []
    if (segments.length === 0) continue
    const metadata = regionMetadataList[regionIndex]
    const baseRegionId =
      metadata?.capacityMeshNodeId ?? metadata?.serializedRegionId
    if (!baseRegionId) continue
    if (
      regionHasNonCrampedActiveLayerTransition(solvedTinySolver, {
        segments,
        changedPreloadedRouteIds,
      })
    ) {
      transitionRegionIds.add(baseRegionId)
    }
  }

  return transitionRegionIds
}

const canSplitTargetRegions = (
  baseSerializedGraph: SerializedHyperGraph,
  context: {
    minViaPadDiameter: number
    targetRegionIds: ReadonlySet<string>
  },
): boolean => {
  const candidateGraph = structuredClone(baseSerializedGraph)
  splitSubViaMultiLayerRegions({
    serializedHyperGraph: candidateGraph,
    minViaPadDiameter: context.minViaPadDiameter,
    targetRegionIds: context.targetRegionIds,
  })
  return preservesActiveConnectionReachability(candidateGraph)
}

const classifyEligibleSubViaRegions = (
  baseSerializedGraph: SerializedHyperGraph,
  minViaPadDiameter: number,
): {
  eligibleIds: string[]
  drillCoreSet: Set<string>
} => {
  const portById = new Map(
    baseSerializedGraph.ports.map((port) => [port.portId, port]),
  )
  const preloadedCrossLayerRegionIds = collectPreloadedCrossLayerRegionIds(
    baseSerializedGraph.ports,
  )
  const eligibleIds: string[] = []
  const drillCoreSet = new Set<string>()

  for (const region of baseSerializedGraph.regions) {
    const eligible = shouldSplitSubViaRegion(region, {
      minViaPadDiameter,
      portById,
      preloadedCrossLayerRegionIds,
    })
    if (!eligible) continue
    eligibleIds.push(region.regionId)
    if (isSubViaDrillCoreRegion(region, minViaPadDiameter)) {
      drillCoreSet.add(region.regionId)
    }
  }

  return { eligibleIds, drillCoreSet }
}

/**
 * Detects non-cramped active layer transitions inside sub-drill-core cells on
 * converged solves and returns all eligible sub-via multi-layer regions when
 * per-layer decoupling preserves static reachability for every connection.
 */
export const expandSubViaCorridorViolations = (
  input: SubViaCorridorViolationInput,
): string[] => {
  const { minViaPadDiameter, baseSerializedGraph } = input
  if (
    !isPositiveViaPadDiameter(minViaPadDiameter) ||
    !hasConvergedWithoutGreedyTimeout(input)
  ) {
    return []
  }

  const transitionRegionIds = collectNonCrampedLayerChangeRegionIds(
    input.solvedTinySolver,
    input.changedPreloadedRouteIds,
  )
  if (transitionRegionIds.size === 0) {
    return []
  }

  const classified = classifyEligibleSubViaRegions(
    baseSerializedGraph,
    minViaPadDiameter,
  )
  const hasDrillCoreSeed = [...transitionRegionIds].some(
    (regionId) =>
      classified.drillCoreSet.has(regionId) &&
      !input.alreadySplitRegionIds.has(regionId),
  )
  if (!hasDrillCoreSeed) {
    return []
  }

  const fullTargetSet = new Set<string>([
    ...input.alreadySplitRegionIds,
    ...classified.eligibleIds,
  ])
  if (
    !canSplitTargetRegions(baseSerializedGraph, {
      minViaPadDiameter,
      targetRegionIds: fullTargetSet,
    })
  ) {
    return []
  }

  return classified.eligibleIds.filter(
    (regionId) => !input.alreadySplitRegionIds.has(regionId),
  )
}
