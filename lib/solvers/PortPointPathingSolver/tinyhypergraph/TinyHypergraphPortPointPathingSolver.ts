import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import type { GraphicsObject } from "graphics-debug"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type { InputNodeWithPortPoints } from "lib/solvers/PortPointPathingSolver/PortPointPathingSolver"
import { calculateNodeProbabilityOfFailure } from "lib/solvers/UnravelSolver/calculateCrossingProbabilityOfFailure"
import type { CapacityMeshNodeId, SimpleRouteConnection } from "lib/types"
import type {
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import { getIntraNodeCrossingsUsingCircle } from "lib/utils/getIntraNodeCrossingsUsingCircle"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import type {
  DuplicateCongestedPortSolverReport,
  TinyHyperGraphSectionPipelineInput,
  TinyHyperGraphSectionSolver,
  TinyHyperGraphSolver,
} from "tiny-hypergraph/lib/index"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import type { HgPortPointPathingSolverParams } from "../hgportpointpathingsolver/types"
import {
  DUPLICATE_PORT_TRAVERSAL_PENALTY,
  TinyHyperGraphSectionPipelineWithTerminalNetIds,
} from "./TinyHyperGraphSectionPipelineWithTerminalNetIds"
import {
  type PreloadedTraceSegmentBaseline,
  type RouteMetadata,
  type TinyPortMetadata,
  type TinyRouteConnection,
  buildInputNodesWithPortPoints,
  buildSerializedTinyGraph,
  capturePreloadedTraceSegmentBaseline,
  getTinyHyperGraphPipelineMaxIterations,
} from "./buildSerializedTinyGraph"
import {
  type ComputeCostSummary,
  type DownstreamCandidateSummary,
  type Iterations,
  buildComputeCostSummary,
  buildConfiguredTinyPipelineInput,
  buildTinyPortfolioMetrics,
  createAlternativeTraceDensityInput,
  resolveCongestionDuplicatedGraph,
  selectOrderedConnections,
  shouldEvaluateTraceDensityAlternative,
  shouldSelectTraceDensityAlternative,
} from "./buildTinyPortfolioMetrics"
import { expandSubViaCorridorViolations } from "./expandSubViaCorridorViolations"
import { hasSameNetMultiLayerSplitReentry } from "./hasSameNetMultiLayerSplitReentry"
import {
  type PreloadedTraceConnectionId,
  hasPreloadedTraceSectionMetadata,
} from "./serializePreloadedTraceAssignments"
import { splitSubViaMultiLayerRegions } from "./splitSubViaMultiLayerRegions"

export {
  type ComputeCostSummary,
  type DownstreamCandidateSummary,
  type Iterations,
  shouldEvaluateTraceDensityAlternative,
  shouldSelectTraceDensityAlternative,
}

export type ChangedPreloadedTraceSection = {
  connectionName: PreloadedTraceConnectionId
  traceId: string
  startRoutePosition: number
  endRoutePosition: number
  connection: SimpleRouteConnection
}

type CandidatePortfolioPhase =
  | "primary"
  | "alternative"
  | "subViaSplit"
  | "complete"

type AssignedPortPointContext = {
  solvedTinySolver: TinyHyperGraphSolver
  routeId: number
  portId: number
}

type SolvedPortPointPairsContext = {
  solvedTinySolver: TinyHyperGraphSolver
  changedPreloadedRouteIds?: ReadonlySet<number>
  linkPairPortPointIds: boolean
}

const MAX_SUB_VIA_REFINEMENT_PASSES = 1

const formatSegmentKey = (
  serializedRegionId: string,
  ports: [string, string],
): string => {
  const [firstPortId, secondPortId] =
    ports[0] <= ports[1] ? [ports[0], ports[1]] : [ports[1], ports[0]]
  return JSON.stringify([serializedRegionId, firstPortId, secondPortId])
}

const readOptionalString = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    return value
  }
  return undefined
}

const requireSerializedTopologyId = (
  value: unknown,
  routeId: number,
): string => {
  if (typeof value === "string" && value.length > 0) {
    return value
  }
  throw new Error(
    `Tiny hypergraph preloaded route ${routeId} has a segment without serialized topology IDs`,
  )
}

const resolvePortPointId = (
  portMetadata: TinyPortMetadata | undefined,
  portId: number,
): string => {
  const explicitId = portMetadata?.serializedPortId ?? portMetadata?.portId
  return String(explicitId ?? `tiny-port-${portId}`)
}

export class TinyHypergraphPortPointPathingSolver extends BaseSolver {
  private readonly orderedConnections: TinyRouteConnection[]
  private readonly baseSerializedGraph: SerializedHyperGraph
  private readonly splitSubViaRegionIds = new Set<string>()
  private subViaRefinementPassCount = 0
  private tinyPipelineSolver!: TinyHyperGraphSectionPipelineWithTerminalNetIds
  private primaryTinyPipelineSolver?: TinyHyperGraphSectionPipelineWithTerminalNetIds
  private alternativeTinyPipelineSolver?: TinyHyperGraphSectionPipelineWithTerminalNetIds
  private alternativeTinyPipelineInput?: TinyHyperGraphSectionPipelineInput
  private preSplitTinyPipelineSolver?: TinyHyperGraphSectionPipelineWithTerminalNetIds
  private subViaSplitInputNodes?: InputNodeWithPortPoints[]
  private subViaPreloadedBaseline?: PreloadedTraceSegmentBaseline
  private candidatePortfolioPhase: CandidatePortfolioPhase = "primary"
  private primaryCandidateSummary?: DownstreamCandidateSummary
  private alternativeCandidateSummary?: DownstreamCandidateSummary
  private alternativeCandidateEvaluated = false
  private selectedCandidate: "primary" | "alternative" = "primary"
  private duplicateCongestedPortReport?: DuplicateCongestedPortSolverReport
  private duplicateCongestedPortError?: string
  private duplicatedPortCount = 0
  private inputNodeWithPortPoints!: InputNodeWithPortPoints[]
  private originalRegionById: Map<
    CapacityMeshNodeId,
    HgPortPointPathingSolverParams["graph"]["regions"][number]
  >
  private originalRegionIds: Set<CapacityMeshNodeId>
  private rootConnectionNameByConnectionId: Map<string, string | undefined>
  private simpleRouteConnectionById: Map<
    string,
    HgPortPointPathingSolverParams["connections"][number]["simpleRouteConnection"]
  >
  private computeCostSummary?: ComputeCostSummary
  private originalPreloadedSegmentKeysByConnectionId!: PreloadedTraceSegmentBaseline
  private statsSnapshot: Record<string, any> = {}
  private statsSnapshotDirty = false
  private asyncRunning = false

  constructor(private params: HgPortPointPathingSolverParams) {
    super()
    this.orderedConnections = selectOrderedConnections(params)
    this.rootConnectionNameByConnectionId = new Map(
      this.orderedConnections.map((connection) => [
        connection.connectionId,
        connection.simpleRouteConnection.__rootConnectionNames?.[0],
      ]),
    )
    this.simpleRouteConnectionById = new Map(
      this.orderedConnections.map((connection) => [
        connection.connectionId,
        connection.simpleRouteConnection,
      ]),
    )
    this.originalRegionById = new Map(
      params.graph.regions.map((region) => [region.regionId, region]),
    )
    this.originalRegionIds = new Set(this.originalRegionById.keys())
    this.baseSerializedGraph = buildSerializedTinyGraph({
      ...params,
      connections: this.orderedConnections,
    })
    this.MAX_ITERATIONS = 0
    this.initializeCandidatePass(this.baseSerializedGraph)
    this.defineDeferredStatsProperty()
  }

  private initializeCandidatePass(serializedGraph: SerializedHyperGraph): void {
    this.originalPreloadedSegmentKeysByConnectionId =
      capturePreloadedTraceSegmentBaseline(serializedGraph)
    const duplication = resolveCongestionDuplicatedGraph(
      serializedGraph,
      this.params,
    )
    this.duplicateCongestedPortReport = duplication.report
    this.duplicateCongestedPortError = duplication.error
    this.duplicatedPortCount = duplication.duplicatedPortCount
    this.computeCostSummary = undefined

    const tinyPipelineInput = buildConfiguredTinyPipelineInput(
      serializedGraph,
      { graphForTiny: duplication.graphForTiny, params: this.params },
    )
    this.tinyPipelineSolver = this.createPipelineSolver(tinyPipelineInput)
    this.primaryTinyPipelineSolver = this.tinyPipelineSolver
    this.alternativeTinyPipelineSolver = undefined
    this.alternativeTinyPipelineInput = createAlternativeTraceDensityInput(
      tinyPipelineInput,
      this.orderedConnections.length,
    )
    this.primaryCandidateSummary = undefined
    this.alternativeCandidateSummary = undefined
    this.alternativeCandidateEvaluated = false
    this.selectedCandidate = "primary"
    this.candidatePortfolioPhase = "primary"

    const passMaxIterations =
      getTinyHyperGraphPipelineMaxIterations(tinyPipelineInput) *
      (this.alternativeTinyPipelineInput ? 2 : 1)
    this.MAX_ITERATIONS += passMaxIterations
    this.inputNodeWithPortPoints = buildInputNodesWithPortPoints(
      this.params,
      duplication.graphForTiny,
    )
  }

  private createPipelineSolver(
    inputProblem: TinyHyperGraphSectionPipelineInput,
  ): TinyHyperGraphSectionPipelineWithTerminalNetIds {
    return new TinyHyperGraphSectionPipelineWithTerminalNetIds(inputProblem, {
      useSelectiveReripRouting:
        this.params.flags.USE_SELECTIVE_RERIP_ROUTING === true,
      usePreparedPortPointRouting:
        this.params.flags.USE_PREPARED_PORT_POINT_ROUTING === true,
    })
  }

  private defineDeferredStatsProperty(): void {
    // Materialize progress snapshots lazily so inner search steps avoid per-step object copies.
    Object.defineProperty(this, "stats", {
      configurable: true,
      enumerable: true,
      get: (): Record<string, any> => this.getStatsSnapshot(),
      set: (stats: Record<string, any>): void => {
        this.statsSnapshot = stats
        this.statsSnapshotDirty = false
      },
    })
  }

  getSolverName(): string {
    return "TinyHypergraphPortPointPathingSolver"
  }

  private collectPreloadedRouteIndex(solvedTinySolver: TinyHyperGraphSolver): {
    routeIdByConnectionId: Map<PreloadedTraceConnectionId, number>
    solvedSegmentKeysByRouteId: Map<number, Set<string>>
  } {
    const routeIdByConnectionId = new Map<PreloadedTraceConnectionId, number>()
    const solvedSegmentKeysByRouteId = new Map<number, Set<string>>()
    for (
      let routeId = 0;
      routeId < solvedTinySolver.problem.routeCount;
      routeId++
    ) {
      const routeMetadata = this.getRouteMetadata(solvedTinySolver, routeId)
      if (!hasPreloadedTraceSectionMetadata(routeMetadata)) continue
      routeIdByConnectionId.set(routeMetadata.connectionId, routeId)
      solvedSegmentKeysByRouteId.set(routeId, new Set<string>())
    }
    return { routeIdByConnectionId, solvedSegmentKeysByRouteId }
  }

  private recordPreloadedSegmentKey(
    solvedTinySolver: TinyHyperGraphSolver,
    entry: {
      serializedRegionId: unknown
      segment: [number, number, number]
      solvedSegmentKeysByRouteId: ReadonlyMap<number, Set<string>>
    },
  ): void {
    const [routeId, fromPortId, toPortId] = entry.segment
    const segmentKeys = entry.solvedSegmentKeysByRouteId.get(routeId)
    if (!segmentKeys) return

    const portMetadata = solvedTinySolver.topology.portMetadata ?? []
    const regionId = requireSerializedTopologyId(
      entry.serializedRegionId,
      routeId,
    )
    const fromPort = requireSerializedTopologyId(
      portMetadata[fromPortId]?.serializedPortId,
      routeId,
    )
    const toPort = requireSerializedTopologyId(
      portMetadata[toPortId]?.serializedPortId,
      routeId,
    )
    segmentKeys.add(formatSegmentKey(regionId, [fromPort, toPort]))
  }

  private recordSolvedPreloadedRegionSegments(
    solvedTinySolver: TinyHyperGraphSolver,
    solvedSegmentKeysByRouteId: ReadonlyMap<number, Set<string>>,
  ): void {
    const regionSegments = solvedTinySolver.state.regionSegments
    const regionMetadata = solvedTinySolver.topology.regionMetadata
    for (let regionId = 0; regionId < regionSegments.length; regionId++) {
      const metadata = regionMetadata?.[regionId]
      const canonicalRegionId =
        metadata?.capacityMeshNodeId ?? metadata?.serializedRegionId
      for (const segment of regionSegments[regionId] ?? []) {
        this.recordPreloadedSegmentKey(solvedTinySolver, {
          serializedRegionId: canonicalRegionId,
          segment,
          solvedSegmentKeysByRouteId,
        })
      }
    }
  }

  private resolveRetainedSolvedKeysOrThrow(
    connectionId: PreloadedTraceConnectionId,
    context: {
      initialKeys: ReadonlySet<string>
      routeId: number | undefined
      solvedSegmentKeysByRouteId: ReadonlyMap<number, Set<string>>
    },
  ): ReadonlySet<string> {
    if (context.routeId === undefined) {
      throw new Error(
        `Tiny hypergraph lost preloaded trace section "${connectionId}"`,
      )
    }
    const solvedKeys = context.solvedSegmentKeysByRouteId.get(context.routeId)
    if (!solvedKeys) {
      throw new Error(
        `Tiny hypergraph lost preloaded trace section "${connectionId}"`,
      )
    }
    if (context.initialKeys.size > 0 && solvedKeys.size === 0) {
      throw new Error(
        `Tiny hypergraph lost preloaded trace section "${connectionId}"`,
      )
    }
    return solvedKeys
  }

  private getChangedPreloadedRouteIds(
    solvedTinySolver: TinyHyperGraphSolver,
  ): Set<number> {
    const { routeIdByConnectionId, solvedSegmentKeysByRouteId } =
      this.collectPreloadedRouteIndex(solvedTinySolver)
    this.recordSolvedPreloadedRegionSegments(
      solvedTinySolver,
      solvedSegmentKeysByRouteId,
    )

    const changedPreloadedRouteIds = new Set<number>()
    for (const [connectionId, initialKeys] of this
      .originalPreloadedSegmentKeysByConnectionId) {
      const routeId = routeIdByConnectionId.get(connectionId)
      const solvedKeys = this.resolveRetainedSolvedKeysOrThrow(connectionId, {
        initialKeys,
        routeId,
        solvedSegmentKeysByRouteId,
      })
      const keysMatch =
        initialKeys.size === solvedKeys.size &&
        [...initialKeys].every((key) => solvedKeys.has(key))
      if (keysMatch) continue
      if (this.getRouteMetadata(solvedTinySolver, routeId!)?.isFixed) {
        throw new Error(
          `Tiny hypergraph changed fixed preloaded trace section "${connectionId}"`,
        )
      }
      changedPreloadedRouteIds.add(routeId!)
    }

    return changedPreloadedRouteIds
  }

  private shouldIncludeSolvedSegmentRoute(
    routeId: number,
    context: SolvedPortPointPairsContext,
  ): boolean {
    if (!context.changedPreloadedRouteIds) return true
    const routeMetadata = this.getRouteMetadata(
      context.solvedTinySolver,
      routeId,
    )
    if (!hasPreloadedTraceSectionMetadata(routeMetadata)) return true
    return context.changedPreloadedRouteIds.has(routeId)
  }

  private buildSolvedSegmentPair(
    segment: [number, number, number],
    context: SolvedPortPointPairsContext,
  ): [PortPoint, PortPoint] {
    const [routeId, fromPortId, toPortId] = segment
    const startPoint = this.createAssignedPortPoint({
      solvedTinySolver: context.solvedTinySolver,
      routeId,
      portId: fromPortId,
    })
    const endPoint = this.createAssignedPortPoint({
      solvedTinySolver: context.solvedTinySolver,
      routeId,
      portId: toPortId,
    })
    if (context.linkPairPortPointIds) {
      startPoint.nextPortPointId = endPoint.portPointId
      endPoint.prevPortPointId = startPoint.portPointId
    }
    return [startPoint, endPoint]
  }

  private collectSolvedPairsByNodeId(
    context: SolvedPortPointPairsContext,
  ): Map<CapacityMeshNodeId, [PortPoint, PortPoint][]> {
    const { solvedTinySolver } = context
    const regionSegments = solvedTinySolver.state.regionSegments
    const regionMetadata = solvedTinySolver.topology.regionMetadata ?? []
    const pairsByNodeId = new Map<
      CapacityMeshNodeId,
      [PortPoint, PortPoint][]
    >()

    for (let regionId = 0; regionId < regionSegments.length; regionId++) {
      const originalRegionId = regionMetadata[regionId]?.capacityMeshNodeId
      if (!originalRegionId || !this.originalRegionIds.has(originalRegionId)) {
        continue
      }
      const existingPairs = pairsByNodeId.get(originalRegionId) ?? []
      for (const segment of regionSegments[regionId] ?? []) {
        if (!this.shouldIncludeSolvedSegmentRoute(segment[0], context)) continue
        existingPairs.push(this.buildSolvedSegmentPair(segment, context))
      }
      if (existingPairs.length > 0) {
        pairsByNodeId.set(originalRegionId, existingPairs)
      }
    }

    return pairsByNodeId
  }

  private summarizePipelineCandidate(
    pipeline: TinyHyperGraphSectionPipelineWithTerminalNetIds,
  ): DownstreamCandidateSummary {
    const solvedTinySolver = pipeline.getSolvedTinySolver()
    let segmentCount = 0
    let layerChangeCount = 0
    for (const segments of solvedTinySolver.state.regionSegments) {
      segmentCount += segments.length
      for (const [, fromPortId, toPortId] of segments) {
        if (
          solvedTinySolver.topology.portZ[fromPortId] !==
          solvedTinySolver.topology.portZ[toPortId]
        ) {
          layerChangeCount += 1
        }
      }
    }

    const pairsByNodeId = this.collectSolvedPairsByNodeId({
      solvedTinySolver,
      linkPairPortPointIds: false,
    })
    let nodePfSum = 0
    let nodePfSquaredSum = 0
    let nodePfMax = 0
    let squaredNodePortPointCount = 0

    for (const originalRegion of this.params.graph.regions) {
      const portPointsInPairs = pairsByNodeId.get(originalRegion.regionId)
      if (!portPointsInPairs || portPointsInPairs.length === 0) continue
      const solvedNode: NodeWithPortPoints = {
        capacityMeshNodeId: originalRegion.d.capacityMeshNodeId,
        center: originalRegion.d.center,
        width: originalRegion.d.width,
        height: originalRegion.d.height,
        portPoints: portPointsInPairs.flat(),
        portPointsInPairs,
        availableZ: originalRegion.d.availableZ,
      }
      const crossings = getIntraNodeCrossingsUsingCircle(solvedNode)
      const nodePf = calculateNodeProbabilityOfFailure(
        originalRegion.d,
        crossings.numSameLayerCrossings,
        crossings.numEntryExitLayerChanges,
        crossings.numTransitionPairCrossings,
      )
      nodePfSum += nodePf
      nodePfSquaredSum += nodePf * nodePf
      nodePfMax = Math.max(nodePfMax, nodePf)
      squaredNodePortPointCount += solvedNode.portPoints.length ** 2
    }

    return {
      nodePfSum,
      nodePfSquaredSum,
      nodePfMax,
      squaredNodePortPointCount,
      segmentCount,
      layerChangeCount,
      changedPreloadedTraceSectionCount:
        this.getChangedPreloadedRouteIds(solvedTinySolver).size,
    }
  }

  private shouldEvaluateAlternative(
    summary: DownstreamCandidateSummary,
  ): boolean {
    const routeCount =
      this.primaryTinyPipelineSolver!.getSolvedTinySolver().problem.routeCount
    return (
      this.alternativeTinyPipelineInput !== undefined &&
      shouldEvaluateTraceDensityAlternative(summary, routeCount)
    )
  }

  private shouldSelectAlternative(
    primary: DownstreamCandidateSummary,
    alternative: DownstreamCandidateSummary,
  ): boolean {
    const routeCount =
      this.primaryTinyPipelineSolver!.getSolvedTinySolver().problem.routeCount
    return shouldSelectTraceDensityAlternative(primary, alternative, routeCount)
  }

  private buildSubViaSplitPipelineInput(refinedGraph: SerializedHyperGraph): {
    pipelineInput: TinyHyperGraphSectionPipelineInput
    graphForTiny: SerializedHyperGraph
  } {
    const duplication = resolveCongestionDuplicatedGraph(
      refinedGraph,
      this.params,
    )
    const pipelineInput = buildConfiguredTinyPipelineInput(refinedGraph, {
      graphForTiny: duplication.graphForTiny,
      params: this.params,
    })
    if (this.selectedCandidate === "alternative") {
      pipelineInput.solveGraphOptions = {
        ...pipelineInput.solveGraphOptions,
        TRACE_DENSITY_COST_FACTOR: 1,
      }
    }
    return { pipelineInput, graphForTiny: duplication.graphForTiny }
  }

  private tryStartSubViaRefinementPass(): boolean {
    if (!this.tinyPipelineSolver.solved || this.tinyPipelineSolver.failed) {
      return false
    }
    if (this.subViaRefinementPassCount >= MAX_SUB_VIA_REFINEMENT_PASSES) {
      return false
    }
    const solvedTinySolver = this.tinyPipelineSolver.getSolvedTinySolver()
    const solveGraphSolver =
      this.tinyPipelineSolver.getSolver<TinyHyperGraphSolver>("solveGraph")
    const changedPreloadedRouteIds =
      this.getChangedPreloadedRouteIds(solvedTinySolver)
    const newlyViolatingRegionIds = expandSubViaCorridorViolations({
      baseSerializedGraph: this.baseSerializedGraph,
      minViaPadDiameter: this.params.minViaPadDiameter,
      solvedTinySolver,
      solveGraphStats: solveGraphSolver?.stats,
      changedPreloadedRouteIds,
      alreadySplitRegionIds: this.splitSubViaRegionIds,
    })
    if (newlyViolatingRegionIds.length === 0) {
      return false
    }

    for (const regionId of newlyViolatingRegionIds) {
      this.splitSubViaRegionIds.add(regionId)
    }
    this.subViaRefinementPassCount += 1

    const refinedGraph = structuredClone(this.baseSerializedGraph)
    splitSubViaMultiLayerRegions({
      serializedHyperGraph: refinedGraph,
      minViaPadDiameter: this.params.minViaPadDiameter,
      targetRegionIds: this.splitSubViaRegionIds,
    })
    this.subViaPreloadedBaseline =
      capturePreloadedTraceSegmentBaseline(refinedGraph)
    const { pipelineInput, graphForTiny } =
      this.buildSubViaSplitPipelineInput(refinedGraph)
    this.subViaSplitInputNodes = buildInputNodesWithPortPoints(
      this.params,
      graphForTiny,
    )
    this.preSplitTinyPipelineSolver = this.tinyPipelineSolver
    this.tinyPipelineSolver = this.createPipelineSolver(pipelineInput)
    this.MAX_ITERATIONS += getTinyHyperGraphPipelineMaxIterations(pipelineInput)
    this.candidatePortfolioPhase = "subViaSplit"
    return true
  }

  private completeCandidatePortfolio(): void {
    this.candidatePortfolioPhase = "complete"
    this.solved = this.tinyPipelineSolver.solved
    this.failed = this.tinyPipelineSolver.failed
    this.error = this.tinyPipelineSolver.error ?? null
  }

  private finishCandidatePortfolio(): void {
    if (this.tryStartSubViaRefinementPass()) {
      return
    }
    this.completeCandidatePortfolio()
  }

  /** Frozen once the solo pass has run; undefined before that or if it failed. */
  getComputeCostSummary(): ComputeCostSummary | undefined {
    if (this.computeCostSummary) return this.computeCostSummary
    this.computeCostSummary = buildComputeCostSummary(
      this.duplicateCongestedPortReport,
      this.simpleRouteConnectionById,
    )
    return this.computeCostSummary
  }

  private getSelectedCandidateSummary():
    | DownstreamCandidateSummary
    | undefined {
    return this.selectedCandidate === "alternative"
      ? this.alternativeCandidateSummary
      : this.primaryCandidateSummary
  }

  getSolveGraphBenchmarkMetrics() {
    return buildTinyPortfolioMetrics({
      tinyPipelineSolver: this.tinyPipelineSolver,
      selectedSummary: this.getSelectedCandidateSummary(),
      alternativeCandidateEvaluated: this.alternativeCandidateEvaluated,
      selectedCandidate: this.selectedCandidate,
    })
  }

  private advancePrimaryPortfolioPhase(): void {
    const primarySolver = this.primaryTinyPipelineSolver!
    if (primarySolver.failed) {
      this.alternativeTinyPipelineInput = undefined
      this.finishCandidatePortfolio()
      return
    }
    if (!primarySolver.solved) return

    this.primaryCandidateSummary =
      this.summarizePipelineCandidate(primarySolver)
    if (!this.shouldEvaluateAlternative(this.primaryCandidateSummary)) {
      this.alternativeTinyPipelineInput = undefined
      this.finishCandidatePortfolio()
      return
    }

    this.alternativeCandidateEvaluated = true
    this.alternativeTinyPipelineSolver = this.createPipelineSolver(
      this.alternativeTinyPipelineInput!,
    )
    this.tinyPipelineSolver = this.alternativeTinyPipelineSolver
    this.candidatePortfolioPhase = "alternative"
  }

  private advanceAlternativePortfolioPhase(): void {
    if (!this.tinyPipelineSolver.solved && !this.tinyPipelineSolver.failed) {
      return
    }
    if (this.tinyPipelineSolver.solved && !this.tinyPipelineSolver.failed) {
      this.alternativeCandidateSummary = this.summarizePipelineCandidate(
        this.tinyPipelineSolver,
      )
    }
    const useAlternative = Boolean(
      this.alternativeCandidateSummary &&
        this.primaryCandidateSummary &&
        this.shouldSelectAlternative(
          this.primaryCandidateSummary,
          this.alternativeCandidateSummary,
        ),
    )
    if (useAlternative) {
      this.selectedCandidate = "alternative"
      this.primaryTinyPipelineSolver = undefined
    } else {
      this.tinyPipelineSolver = this.primaryTinyPipelineSolver!
    }
    this.alternativeTinyPipelineSolver = undefined
    this.alternativeTinyPipelineInput = undefined
    this.finishCandidatePortfolio()
  }

  private isSubViaSplitCandidateAcceptable(): boolean {
    if (!this.tinyPipelineSolver.solved || this.tinyPipelineSolver.failed) {
      return false
    }
    const solvedTinySolver = this.tinyPipelineSolver.getSolvedTinySolver()
    return !hasSameNetMultiLayerSplitReentry(
      solvedTinySolver,
      this.splitSubViaRegionIds,
    )
  }

  private advanceSubViaSplitPortfolioPhase(): void {
    if (!this.tinyPipelineSolver.solved && !this.tinyPipelineSolver.failed) {
      return
    }
    if (this.isSubViaSplitCandidateAcceptable()) {
      if (this.subViaSplitInputNodes) {
        this.inputNodeWithPortPoints = this.subViaSplitInputNodes
      }
      if (this.subViaPreloadedBaseline) {
        this.originalPreloadedSegmentKeysByConnectionId =
          this.subViaPreloadedBaseline
      }
      const splitSummary = this.summarizePipelineCandidate(
        this.tinyPipelineSolver,
      )
      if (this.selectedCandidate === "alternative") {
        this.alternativeCandidateSummary = splitSummary
      } else {
        this.primaryCandidateSummary = splitSummary
      }
    } else {
      this.tinyPipelineSolver = this.preSplitTinyPipelineSolver!
      this.splitSubViaRegionIds.clear()
    }
    this.preSplitTinyPipelineSolver = undefined
    this.subViaSplitInputNodes = undefined
    this.subViaPreloadedBaseline = undefined
    this.completeCandidatePortfolio()
  }

  private computePortfolioProgress(): number {
    if (this.candidatePortfolioPhase === "complete") {
      return 1
    }
    if (this.candidatePortfolioPhase === "subViaSplit") {
      return 0.75 + this.tinyPipelineSolver.progress * 0.25
    }
    if (this.candidatePortfolioPhase === "alternative") {
      return 0.5 + this.tinyPipelineSolver.progress * 0.5
    }
    if (this.alternativeTinyPipelineInput) {
      return this.tinyPipelineSolver.progress * 0.5
    }
    return this.tinyPipelineSolver.progress
  }

  _step(): void {
    this.tinyPipelineSolver.step()
    if (this.candidatePortfolioPhase === "primary") {
      this.advancePrimaryPortfolioPhase()
    } else if (this.candidatePortfolioPhase === "alternative") {
      this.advanceAlternativePortfolioPhase()
    } else if (this.candidatePortfolioPhase === "subViaSplit") {
      this.advanceSubViaSplitPortfolioPhase()
    }

    const isComplete = this.candidatePortfolioPhase === "complete"
    this.solved = isComplete && this.tinyPipelineSolver.solved
    this.failed = isComplete && this.tinyPipelineSolver.failed
    this.error = this.failed ? (this.tinyPipelineSolver.error ?? null) : null
    this.progress = this.computePortfolioProgress()
    this.statsSnapshotDirty = true
    this.activeSubSolver = this.tinyPipelineSolver.activeSubSolver ?? null
  }

  private hasRemainingAsyncIterations(stopAtIteration: number): boolean {
    if (this.solved || this.failed) {
      return false
    }
    return this.iterations < stopAtIteration
  }

  private async advancePreparedSubSolverAsync(
    runtime: SolverRuntimeExecutor | undefined,
    stopAtIteration: number,
  ): Promise<boolean> {
    if (!runtime) return false
    const phase = this.tinyPipelineSolver.activeSubSolver
    if (!(phase instanceof PreparedPortPointRoutingSolver)) {
      return false
    }
    const previousIterations = phase.iterations
    await phase.solveAsync(
      runtime,
      previousIterations + Math.max(0, stopAtIteration - this.iterations),
    )
    const terminal = phase.solved || phase.failed
    const consumed = Math.max(
      0,
      phase.iterations - previousIterations - (terminal ? 1 : 0),
    )
    this.tinyPipelineSolver.iterations += consumed
    this.iterations += consumed
    return this.iterations >= stopAtIteration
  }

  async solveAsync(
    runtime?: SolverRuntimeExecutor,
    stopAtIteration = Infinity,
  ): Promise<void> {
    if (this.asyncRunning) {
      throw new Error("Port-point solveAsync is already running")
    }
    this.asyncRunning = true
    try {
      while (this.hasRemainingAsyncIterations(stopAtIteration)) {
        const reachedStop = await this.advancePreparedSubSolverAsync(
          runtime,
          stopAtIteration,
        )
        if (reachedStop) break
        this.step()
      }
    } catch (error) {
      this.failed = true
      this.error = `Port-point asynchronous solve failed: ${error}`
      throw error
    } finally {
      this.asyncRunning = false
    }
  }

  private getStatsSnapshot(): Record<string, any> {
    if (!this.statsSnapshotDirty) return this.statsSnapshot
    const optimizeSectionSolver =
      this.tinyPipelineSolver.getSolver<TinyHyperGraphSectionSolver>(
        "optimizeSection",
      )
    const currentTinySolver = this.getCurrentTinySolver()
    this.statsSnapshot = {
      duplicateCongestedPortSourceCount:
        this.duplicateCongestedPortReport?.duplicatedPorts.length ?? 0,
      duplicateCongestedPortCount: this.duplicatedPortCount,
      duplicateCongestedPortFallbackToOriginal: Boolean(
        this.duplicateCongestedPortError,
      ),
      duplicateCongestedPortPenalty:
        this.duplicatedPortCount > 0 ? DUPLICATE_PORT_TRAVERSAL_PENALTY : 0,
      duplicateCongestedPortPenaltyCount:
        this.tinyPipelineSolver.duplicatePortPenaltyCount,
      metadataPortPenaltyCount:
        this.tinyPipelineSolver.metadataPortPenaltyCount,
      crampedPortPenalty: this.tinyPipelineSolver.crampedPortTraversalPenalty,
      crampedPortPenaltyCount: this.tinyPipelineSolver.crampedPortPenaltyCount,
      preloadedPortCount: this.tinyPipelineSolver.preloadedPortCount,
      preloadedFixedSegmentCount:
        this.tinyPipelineSolver.preloadedFixedSegmentCount,
      duplicateCongestedPortError: this.duplicateCongestedPortError,
      subViaRefinementPassCount: this.subViaRefinementPassCount,
      subViaSplitRegionCount: this.splitSubViaRegionIds.size,
      candidatePortfolioPhase: this.candidatePortfolioPhase,
      candidatePortfolioSelectedCandidate: this.selectedCandidate,
      candidatePortfolioPrimarySummary: this.primaryCandidateSummary,
      candidatePortfolioAlternativeSummary: this.alternativeCandidateSummary,
      ...this.tinyPipelineSolver.stats,
      ...currentTinySolver?.stats,
      ...optimizeSectionSolver?.stats,
      currentStage: this.tinyPipelineSolver.getCurrentStageName(),
      stageStats: this.tinyPipelineSolver.getStageStats(),
    }
    this.statsSnapshotDirty = false
    return this.statsSnapshot
  }

  preview(): GraphicsObject {
    return this.tinyPipelineSolver.preview()
  }

  private getCurrentTinySolver(): TinyHyperGraphSolver | undefined {
    const optimizeSectionSolver =
      this.tinyPipelineSolver.getSolver<TinyHyperGraphSectionSolver>(
        "optimizeSection",
      )
    if (optimizeSectionSolver?.solved && !optimizeSectionSolver.failed) {
      return optimizeSectionSolver.getSolvedSolver()
    }
    const solveGraphSolver =
      this.tinyPipelineSolver.getSolver<TinyHyperGraphSolver>("solveGraph")
    return solveGraphSolver ?? undefined
  }

  private getSolvedTinySolver(): TinyHyperGraphSolver {
    return this.tinyPipelineSolver.getSolvedTinySolver()
  }

  private getRouteMetadata(
    solvedTinySolver: TinyHyperGraphSolver,
    routeId: number,
  ): RouteMetadata | undefined {
    return solvedTinySolver.problem.routeMetadata?.[routeId] as
      | RouteMetadata
      | undefined
  }

  private resolveRootConnectionName(
    routeMetadata: RouteMetadata | undefined,
  ): string | undefined {
    if (!routeMetadata) return undefined
    return (
      this.rootConnectionNameByConnectionId.get(routeMetadata.connectionId) ??
      routeMetadata.mutuallyConnectedNetworkId
    )
  }

  private resolveTerminalPcbPortId(
    portMetadata: TinyPortMetadata | undefined,
  ): string | undefined {
    if (!this.params.preserveTerminalPcbPortIds) return undefined
    return readOptionalString(portMetadata?.pcb_port_id)
  }

  private createAssignedPortPoint(
    context: AssignedPortPointContext,
  ): PortPoint {
    const { solvedTinySolver, routeId, portId } = context
    const routeMetadata = this.getRouteMetadata(solvedTinySolver, routeId)
    const connectionName = routeMetadata
      ? (routeMetadata.simpleRouteConnection?.name ??
        routeMetadata.connectionId)
      : `route-${routeId}`
    const portMetadata = solvedTinySolver.topology.portMetadata?.[portId] as
      | TinyPortMetadata
      | undefined
    const pcbPortId = this.resolveTerminalPcbPortId(portMetadata)

    return {
      portPointId: resolvePortPointId(portMetadata, portId),
      x: solvedTinySolver.topology.portX[portId],
      y: solvedTinySolver.topology.portY[portId],
      z: solvedTinySolver.topology.portZ[portId],
      connectionName,
      rootConnectionName: this.resolveRootConnectionName(routeMetadata),
      ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
      prevPortPointId: readOptionalString(portMetadata?.prevPortPointId),
      nextPortPointId: readOptionalString(portMetadata?.nextPortPointId),
    }
  }

  private buildChangedPreloadedSection(
    solvedTinySolver: TinyHyperGraphSolver,
    routeId: number,
  ): ChangedPreloadedTraceSection {
    const routeMetadata = this.getRouteMetadata(solvedTinySolver, routeId)
    if (!hasPreloadedTraceSectionMetadata(routeMetadata)) {
      throw new Error(
        `Changed preloaded hypergraph route ${routeId} is missing section metadata`,
      )
    }
    const section = routeMetadata.preloadedTraceSection
    return {
      connectionName: routeMetadata.connectionId,
      traceId: section.traceId,
      startRoutePosition: section.startRoutePosition,
      endRoutePosition: section.endRoutePosition,
      connection: {
        name: routeMetadata.connectionId,
        __rootConnectionNames: [routeMetadata.mutuallyConnectedNetworkId],
        pointsToConnect: [
          {
            x: section.startPoint.x,
            y: section.startPoint.y,
            layer: mapZToLayerName(
              section.startPoint.z,
              this.params.layerCount,
            ),
          },
          {
            x: section.endPoint.x,
            y: section.endPoint.y,
            layer: mapZToLayerName(section.endPoint.z, this.params.layerCount),
          },
        ],
      },
    }
  }

  getOutput(): {
    nodesWithPortPoints: NodeWithPortPoints[]
    inputNodeWithPortPoints: InputNodeWithPortPoints[]
    changedPreloadedTraceSections: ChangedPreloadedTraceSection[]
  } {
    const solvedTinySolver = this.getSolvedTinySolver()
    const changedPreloadedRouteIds =
      this.getChangedPreloadedRouteIds(solvedTinySolver)
    const pairsByNodeId = this.collectSolvedPairsByNodeId({
      solvedTinySolver,
      changedPreloadedRouteIds,
      linkPairPortPointIds: true,
    })

    const nodesWithPortPoints: NodeWithPortPoints[] = []
    for (const originalRegion of this.params.graph.regions) {
      const portPointsInPairs = pairsByNodeId.get(originalRegion.regionId)
      if (!portPointsInPairs || portPointsInPairs.length === 0) continue
      const portPoints = portPointsInPairs.flat()
      nodesWithPortPoints.push({
        capacityMeshNodeId: originalRegion.d.capacityMeshNodeId,
        center: originalRegion.d.center,
        width: originalRegion.d.width,
        height: originalRegion.d.height,
        portPoints,
        portPointsInPairs,
        availableZ: originalRegion.d.availableZ,
      })
    }

    const changedPreloadedTraceSections = [...changedPreloadedRouteIds].map(
      (routeId) => this.buildChangedPreloadedSection(solvedTinySolver, routeId),
    )
    this.stats.changedPreloadedTraceSectionCount =
      changedPreloadedTraceSections.length

    return {
      nodesWithPortPoints,
      inputNodeWithPortPoints: this.inputNodeWithPortPoints,
      changedPreloadedTraceSections,
    }
  }

  computeNodePf(node: InputNodeWithPortPoints): number | null {
    const solvedNode = this.getOutput().nodesWithPortPoints.find(
      (candidate) => candidate.capacityMeshNodeId === node.capacityMeshNodeId,
    )
    return this.computeSolvedNodePf(node.capacityMeshNodeId, solvedNode)
  }

  computeNodePfMap(): Map<string, number | null> {
    const solvedNodeById = new Map(
      this.getOutput().nodesWithPortPoints.map((node) => [
        node.capacityMeshNodeId,
        node,
      ]),
    )
    return new Map(
      this.inputNodeWithPortPoints.map((node) => [
        node.capacityMeshNodeId,
        this.computeSolvedNodePf(
          node.capacityMeshNodeId,
          solvedNodeById.get(node.capacityMeshNodeId),
        ),
      ]),
    )
  }

  private computeSolvedNodePf(
    capacityMeshNodeId: string,
    solvedNode: NodeWithPortPoints | undefined,
  ): number | null {
    const originalRegion = this.originalRegionById.get(capacityMeshNodeId)
    if (!solvedNode || !originalRegion) {
      return null
    }
    const crossings = getIntraNodeCrossingsUsingCircle(solvedNode)
    return calculateNodeProbabilityOfFailure(
      originalRegion.d,
      crossings.numSameLayerCrossings,
      crossings.numEntryExitLayerChanges,
      crossings.numTransitionPairCrossings,
    )
  }

  tryFinalAcceptance(): void {}

  getConstructorParams() {
    return [this.params] as const
  }

  visualize(): GraphicsObject {
    return this.tinyPipelineSolver.visualize()
  }
}
