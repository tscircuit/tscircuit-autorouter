import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import {
  DuplicateCongestedPortSolver,
  type DuplicateCongestedPortSolverReport,
  type TinyHyperGraphSectionPipelineInput,
  type TinyHyperGraphSolver,
  orderConnectionsByNetCardinality,
} from "tiny-hypergraph/lib/index"
import type { HgPortPointPathingSolverParams } from "../hgportpointpathingsolver/types"
import type { TinyHyperGraphSectionPipelineWithTerminalNetIds } from "./TinyHyperGraphSectionPipelineWithTerminalNetIds"
import {
  type TinyRouteConnection,
  asTinyPortMetadata,
  getEffortScale,
  getTinyHyperGraphPipelineInput,
  getTinyRouteConnectionsOrThrow,
  getTinyViaSizeOptions,
} from "./buildSerializedTinyGraph"
import { getSerializedPreloadedTraceStats } from "./serializePreloadedTraceAssignments"

export type DownstreamCandidateSummary = {
  nodePfSum: number
  nodePfSquaredSum: number
  nodePfMax: number
  squaredNodePortPointCount: number
  segmentCount: number
  layerChangeCount: number
  changedPreloadedTraceSectionCount: number
}

export type CongestionDuplicationResult = {
  graphForTiny: SerializedHyperGraph
  report?: DuplicateCongestedPortSolverReport
  error?: string
  duplicatedPortCount: number
}

/** Hypergraph route search iterations. */
export type Iterations = number

/**
 * Which connections were hardest to route in one stage: each pair's solo
 * search iterations, highest first. Pairs at the top usually touch a badly
 * placed part.
 */
export interface ComputeCostSummary {
  readonly metric: "hypergraph_route_search_iterations"
  /** Every pair that was measured, including those cut from topPairs. */
  readonly measuredPairCount: number
  /** The most expensive pairs, highest first; at most 25. */
  readonly topPairs: readonly {
    readonly connectionName: string
    /** Every SRJ connection merged into this one. */
    readonly rootConnectionNames: readonly string[]
    /** Measured endpoints; null for synthetic points such as breakouts. */
    readonly pcbPortIds: readonly [string | null, string | null]
    readonly iterations: Iterations
  }[]
}

// Evaluate an alternate trace-density candidate only when the primary plan
// predicts downstream high-density congestion, and accept it only when it
// disperses trace concentration without inflating failure pressure.
const TRACE_DENSITY_PORTFOLIO_MIN_ROUTE_COUNT = 30
const TRACE_DENSITY_PORTFOLIO_MAX_ROUTE_COUNT = 99
const TRACE_DENSITY_PORTFOLIO_MIN_PF_SUM = 4
const TRACE_DENSITY_PORTFOLIO_MIN_PF_MAX = 1
const TRACE_DENSITY_PORTFOLIO_MIN_CONCENTRATION_PER_ROUTE = 125
const TRACE_DENSITY_PORTFOLIO_MAX_PF_SUM_GROWTH = 1.03
const TRACE_DENSITY_PORTFOLIO_MAX_PF_SQUARED_GROWTH = 1.06
const TRACE_DENSITY_PORTFOLIO_SMALL_GRAPH_MAX_ROUTE_COUNT = 40
const TRACE_DENSITY_PORTFOLIO_SMALL_GRAPH_MAX_CONCENTRATION_RATIO = 0.95
const TRACE_DENSITY_PORTFOLIO_LARGE_GRAPH_MAX_CONCENTRATION_RATIO = 0.92
const TRACE_DENSITY_PORTFOLIO_STRONG_PF_SUM_RATIO = 0.9
const TRACE_DENSITY_PORTFOLIO_STRONG_PF_SQUARED_RATIO = 0.85
const TRACE_DENSITY_PORTFOLIO_STRONG_PF_MAX_RATIO = 0.85
const TRACE_DENSITY_PORTFOLIO_STRONG_CONCENTRATION_RATIO = 0.98
const TRACE_DENSITY_PORTFOLIO_STRONG_SEGMENT_RATIO = 0.97
const COMPUTE_COST_MAX_PAIRS = 25

export const shouldEvaluateTraceDensityAlternative = (
  summary: DownstreamCandidateSummary,
  routeCount: number,
): boolean => {
  return (
    summary.nodePfSum > TRACE_DENSITY_PORTFOLIO_MIN_PF_SUM &&
    summary.nodePfMax > TRACE_DENSITY_PORTFOLIO_MIN_PF_MAX &&
    summary.squaredNodePortPointCount / Math.max(1, routeCount) >=
      TRACE_DENSITY_PORTFOLIO_MIN_CONCENTRATION_PER_ROUTE
  )
}

const stronglyReducesDownstreamPressure = (
  primary: DownstreamCandidateSummary,
  alternative: DownstreamCandidateSummary,
): boolean => {
  return (
    alternative.nodePfSum <=
      primary.nodePfSum * TRACE_DENSITY_PORTFOLIO_STRONG_PF_SUM_RATIO &&
    alternative.nodePfSquaredSum <=
      primary.nodePfSquaredSum *
        TRACE_DENSITY_PORTFOLIO_STRONG_PF_SQUARED_RATIO &&
    alternative.nodePfMax <=
      primary.nodePfMax * TRACE_DENSITY_PORTFOLIO_STRONG_PF_MAX_RATIO &&
    alternative.squaredNodePortPointCount <
      primary.squaredNodePortPointCount *
        TRACE_DENSITY_PORTFOLIO_STRONG_CONCENTRATION_RATIO &&
    alternative.segmentCount <=
      primary.segmentCount * TRACE_DENSITY_PORTFOLIO_STRONG_SEGMENT_RATIO
  )
}

export const shouldSelectTraceDensityAlternative = (
  primary: DownstreamCandidateSummary,
  alternative: DownstreamCandidateSummary,
  routeCount: number,
): boolean => {
  if (
    alternative.changedPreloadedTraceSectionCount >
    primary.changedPreloadedTraceSectionCount
  ) {
    return false
  }
  const maxConcentrationRatio =
    routeCount > TRACE_DENSITY_PORTFOLIO_SMALL_GRAPH_MAX_ROUTE_COUNT
      ? TRACE_DENSITY_PORTFOLIO_LARGE_GRAPH_MAX_CONCENTRATION_RATIO
      : TRACE_DENSITY_PORTFOLIO_SMALL_GRAPH_MAX_CONCENTRATION_RATIO
  const withinPfEnvelope =
    alternative.nodePfSum <=
      primary.nodePfSum * TRACE_DENSITY_PORTFOLIO_MAX_PF_SUM_GROWTH &&
    alternative.nodePfSquaredSum <=
      primary.nodePfSquaredSum * TRACE_DENSITY_PORTFOLIO_MAX_PF_SQUARED_GROWTH
  const improvesDispersion =
    alternative.squaredNodePortPointCount <
      primary.squaredNodePortPointCount * maxConcentrationRatio ||
    stronglyReducesDownstreamPressure(primary, alternative)
  return withinPfEnvelope && improvesDispersion
}

const stripDuplicatePortPreloadMetadata = (
  graphForTiny: SerializedHyperGraph,
): void => {
  for (const port of graphForTiny.ports) {
    const metadata = asTinyPortMetadata(port.d)
    if (typeof metadata.duplicatedFromPortId !== "string") continue
    metadata._preloadedFixedNetIds = undefined
    metadata._preloadedTracePortAssignments = undefined
  }
}

export const resolveCongestionDuplicatedGraph = (
  serializedGraph: SerializedHyperGraph,
  params: HgPortPointPathingSolverParams,
): CongestionDuplicationResult => {
  // Logical port copies cannot create physical room beside immutable copper.
  const hasFixedCopperReservations = serializedGraph.ports.some((port) =>
    Boolean(asTinyPortMetadata(port.d)._preloadedCopperNetIds?.length),
  )
  if (hasFixedCopperReservations) {
    return { graphForTiny: serializedGraph, duplicatedPortCount: 0 }
  }

  const duplicateCongestedPortSolver = new DuplicateCongestedPortSolver(
    serializedGraph,
    {
      duplicatePortProximity: 0.05,
      useSerializedPortPenalties: false,
      routeSolveOptions: {
        ...getTinyViaSizeOptions(params.minViaPadDiameter),
        USE_SPARSE_CANDIDATE_STORAGE: false,
        ACCEPT_BEST_SOLUTION_ON_TIMEOUT: true,
        GREEDY_FINAL_ROUTE_ITERS: 4,
        MAX_ITERATIONS: Math.ceil(2_000_000 * getEffortScale(params.effort)),
        RIP_THRESHOLD_RAMP_ATTEMPTS: 0,
        STATIC_REACHABILITY_PRECHECK: true,
      },
    },
  )
  duplicateCongestedPortSolver.solve()
  if (duplicateCongestedPortSolver.failed) {
    return {
      graphForTiny: serializedGraph,
      error: duplicateCongestedPortSolver.error ?? "unknown error",
      duplicatedPortCount: 0,
    }
  }

  const graphForTiny = duplicateCongestedPortSolver.getOutput()
  stripDuplicatePortPreloadMetadata(graphForTiny)
  const report = duplicateCongestedPortSolver.report
  const duplicatedPortCount =
    report?.duplicatedPorts.reduce(
      (sum, duplicatedPort) => sum + duplicatedPort.duplicatePortIds.length,
      0,
    ) ?? 0
  return { graphForTiny, report, duplicatedPortCount }
}

export const selectOrderedConnections = (
  params: HgPortPointPathingSolverParams,
): TinyRouteConnection[] => {
  const tinyRouteConnections = getTinyRouteConnectionsOrThrow(
    params.connections,
  )
  if (!params.flags.USE_SELECTIVE_RERIP_ROUTING) {
    return tinyRouteConnections
  }
  return orderConnectionsByNetCardinality(
    tinyRouteConnections,
    (connection) => connection.mutuallyConnectedNetworkId,
  )
}

export const buildConfiguredTinyPipelineInput = (
  serializedGraph: SerializedHyperGraph,
  context: {
    graphForTiny: SerializedHyperGraph
    params: HgPortPointPathingSolverParams
  },
): TinyHyperGraphSectionPipelineInput => {
  const preloadedStats = getSerializedPreloadedTraceStats(serializedGraph)
  const hasPreloadOccupancy = preloadedStats.preloadedPortCount > 0
  const usePartialRipWithPreloads =
    hasPreloadOccupancy &&
    context.params.flags.USE_PARTIAL_RIP_ROUTING_WITH_PRELOADED_TRACES === true
  const partialRipEligibilityCount = usePartialRipWithPreloads
    ? Math.max(
        serializedGraph.connections?.length ?? 0,
        preloadedStats.preloadedAssignmentCount,
      )
    : undefined

  return getTinyHyperGraphPipelineInput({
    serializedHyperGraph: {
      ...context.graphForTiny,
      solvedRoutes: serializedGraph.solvedRoutes,
    },
    effort: context.params.effort,
    minViaPadDiameter: context.params.minViaPadDiameter,
    enablePartialRip: !hasPreloadOccupancy || usePartialRipWithPreloads,
    partialRipEligibilityCount,
  })
}

export const createAlternativeTraceDensityInput = (
  tinyPipelineInput: TinyHyperGraphSectionPipelineInput,
  connectionCount: number,
): TinyHyperGraphSectionPipelineInput | undefined => {
  if (
    connectionCount < TRACE_DENSITY_PORTFOLIO_MIN_ROUTE_COUNT ||
    connectionCount > TRACE_DENSITY_PORTFOLIO_MAX_ROUTE_COUNT
  ) {
    return undefined
  }
  return {
    ...tinyPipelineInput,
    solveGraphOptions: {
      ...tinyPipelineInput.solveGraphOptions,
      TRACE_DENSITY_COST_FACTOR: 1,
    },
  }
}

const sortMeasuredPairsDescending = (
  measured: readonly [string, number][],
): [string, number][] => {
  const ordered = [...measured]
  for (let i = 1; i < ordered.length; i++) {
    const current = ordered[i]!
    let j = i - 1
    while (j >= 0 && ordered[j]![1] < current[1]) {
      ordered[j + 1] = ordered[j]!
      j -= 1
    }
    ordered[j + 1] = current
  }
  return ordered
}

export const buildComputeCostSummary = (
  report: DuplicateCongestedPortSolverReport | undefined,
  simpleRouteConnectionById: ReadonlyMap<
    string,
    HgPortPointPathingSolverParams["connections"][number]["simpleRouteConnection"]
  >,
): ComputeCostSummary | undefined => {
  const iterations = report?.routeSearchIterations
  if (!iterations) return undefined
  // Sections generated from earlier-stage copper have no SRJ connection.
  const measured = Object.entries(iterations).filter(([connectionId]) =>
    simpleRouteConnectionById.has(connectionId),
  )
  const topPairs = sortMeasuredPairsDescending(measured)
    .slice(0, COMPUTE_COST_MAX_PAIRS)
    .map(([connectionId, n]) => {
      const connection = simpleRouteConnectionById.get(connectionId)!
      const [start, end] = connection.pointsToConnect
      return Object.freeze({
        connectionName: connection.name,
        rootConnectionNames: Object.freeze([
          ...(connection.__rootConnectionNames ?? [connection.name]),
        ]),
        pcbPortIds: Object.freeze([
          start?.pcb_port_id ?? null,
          end?.pcb_port_id ?? null,
        ] as const),
        iterations: n,
      })
    })
  return Object.freeze({
    metric: "hypergraph_route_search_iterations" as const,
    measuredPairCount: measured.length,
    topPairs: Object.freeze(topPairs),
  })
}

const summarizeFinalRegionSegments = (
  regionSegments: readonly (readonly [number, number, number][])[],
): {
  finalMaxRegionSegmentCount: number
  finalSquaredRegionSegmentCount: number
} => {
  let finalMaxRegionSegmentCount = 0
  let finalSquaredRegionSegmentCount = 0
  for (const segments of regionSegments) {
    const count = segments.length
    if (count > finalMaxRegionSegmentCount) {
      finalMaxRegionSegmentCount = count
    }
    finalSquaredRegionSegmentCount += count * count
  }
  return { finalMaxRegionSegmentCount, finalSquaredRegionSegmentCount }
}

const extractCandidateBenchmarkFields = (
  selectedSummary: DownstreamCandidateSummary | undefined,
): {
  downstreamNodePfSum: number | undefined
  downstreamNodePfSquaredSum: number | undefined
  downstreamNodePfMax: number | undefined
  downstreamSquaredNodePortPointCount: number | undefined
  changedPreloadedTraceSectionCount: number | undefined
  finalSegmentCount: number | undefined
  finalLayerChangeCount: number | undefined
} => {
  if (!selectedSummary) {
    return {
      downstreamNodePfSum: undefined,
      downstreamNodePfSquaredSum: undefined,
      downstreamNodePfMax: undefined,
      downstreamSquaredNodePortPointCount: undefined,
      changedPreloadedTraceSectionCount: undefined,
      finalSegmentCount: undefined,
      finalLayerChangeCount: undefined,
    }
  }
  return {
    downstreamNodePfSum: selectedSummary.nodePfSum,
    downstreamNodePfSquaredSum: selectedSummary.nodePfSquaredSum,
    downstreamNodePfMax: selectedSummary.nodePfMax,
    downstreamSquaredNodePortPointCount:
      selectedSummary.squaredNodePortPointCount,
    changedPreloadedTraceSectionCount:
      selectedSummary.changedPreloadedTraceSectionCount,
    finalSegmentCount: selectedSummary.segmentCount,
    finalLayerChangeCount: selectedSummary.layerChangeCount,
  }
}

/**
 * Aggregates stage-level solve statistics and selected candidate metrics for
 * `TinyHypergraphPortPointPathingSolver.getSolveGraphBenchmarkMetrics`.
 */
export const buildTinyPortfolioMetrics = (context: {
  tinyPipelineSolver: TinyHyperGraphSectionPipelineWithTerminalNetIds
  selectedSummary: DownstreamCandidateSummary | undefined
  alternativeCandidateEvaluated: boolean
  selectedCandidate: "primary" | "alternative"
}) => {
  const solveGraphSolver =
    context.tinyPipelineSolver.getSolver<TinyHyperGraphSolver>("solveGraph")
  if (!solveGraphSolver) return undefined

  const finalRegionMetrics = summarizeFinalRegionSegments(
    solveGraphSolver.state.regionSegments,
  )
  const candidateFields = extractCandidateBenchmarkFields(
    context.selectedSummary,
  )
  const solveGraphStats = solveGraphSolver.stats
  const stageStats = context.tinyPipelineSolver.getStageStats()
  const stageTimeMs = stageStats.solveGraph
    ? stageStats.solveGraph.timeSpent
    : undefined

  return {
    routeCount: solveGraphSolver.problem.routeCount,
    traceDensityCandidateEvaluated: context.alternativeCandidateEvaluated,
    traceDensityCandidateSelected: context.selectedCandidate === "alternative",
    downstreamNodePfSum: candidateFields.downstreamNodePfSum,
    downstreamNodePfSquaredSum: candidateFields.downstreamNodePfSquaredSum,
    downstreamNodePfMax: candidateFields.downstreamNodePfMax,
    downstreamSquaredNodePortPointCount:
      candidateFields.downstreamSquaredNodePortPointCount,
    changedPreloadedTraceSectionCount:
      candidateFields.changedPreloadedTraceSectionCount,
    iterations: solveGraphSolver.iterations,
    timeMs: stageTimeMs,
    ripCount: solveGraphStats.ripCount,
    partialRipCount: solveGraphStats.partialRipCount,
    partiallyRippedRouteCount: solveGraphStats.partiallyRippedRouteCount,
    partiallyRippedSegmentCount: solveGraphStats.partiallyRippedSegmentCount,
    retainedPartialRipSegmentCount:
      solveGraphStats.retainedPartialRipSegmentCount,
    firstMaxRegionCost: solveGraphStats.firstMaxRegionCost,
    bestMaxRegionCost: solveGraphStats.bestMaxRegionCost,
    firstTotalRegionCost: solveGraphStats.firstTotalRegionCost,
    bestTotalRegionCost: solveGraphStats.bestTotalRegionCost,
    firstSegmentCount: solveGraphStats.firstSegmentCount,
    bestSolvedSegmentCount: solveGraphStats.bestSolvedSegmentCount,
    bestSolvedMaxRegionSegmentCount:
      solveGraphStats.bestSolvedMaxRegionSegmentCount,
    bestSolvedSquaredRegionSegmentCount:
      solveGraphStats.bestSolvedSquaredRegionSegmentCount,
    finalMaxRegionSegmentCount: finalRegionMetrics.finalMaxRegionSegmentCount,
    finalSquaredRegionSegmentCount:
      finalRegionMetrics.finalSquaredRegionSegmentCount,
    finalSegmentCount: candidateFields.finalSegmentCount,
    finalLayerChangeCount: candidateFields.finalLayerChangeCount,
    warmupFullRipAttempts: solveGraphStats.partialRipWarmupFullRipAttempts,
    complexityAwareSelection:
      solveGraphStats.partialRipComplexityAwareSelection,
    targetReached: solveGraphStats.partialRipTargetReached,
    outsideInCompletedRouteCount: solveGraphStats.outsideInCompletedRouteCount,
    outsideInFallbackRouteCount: solveGraphStats.outsideInFallbackRouteCount,
    outsideInForwardExpansionCount:
      solveGraphStats.outsideInForwardExpansionCount,
    outsideInReverseExpansionCount:
      solveGraphStats.outsideInReverseExpansionCount,
  }
}
