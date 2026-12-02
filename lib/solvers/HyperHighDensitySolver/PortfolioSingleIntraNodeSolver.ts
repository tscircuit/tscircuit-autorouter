import {
  HighDensitySolverA01,
  HighDensitySolverA03 as HighDensityA03Solver,
  type StaticSegmentValidator,
} from "@tscircuit/high-density-a01"
import { HighDensitySolverA13 } from "@tscircuit/high-density-a13"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { HighDensityBoardGeometry } from "lib/types/high-density-board-geometry"
import type {
  HighDensityIntraNodeRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { BaseSolver } from "../BaseSolver"
import { CachedIntraNodeRouteSolver } from "../HighDensitySolver/CachedIntraNodeRouteSolver"
import { decomposePriorityTasks } from "../HighDensitySolver/decomposePriorityTasks"
import { IntraNodeRouteSolver } from "../HighDensitySolver/IntraNodeSolver"
import { MultiHeadPolyLineIntraNodeSolver3 } from "../HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/MultiHeadPolyLineIntraNodeSolver3_ViaPossibilitiesSolverIntegration"
import { PriorityDagIntraNodeSolver } from "../HighDensitySolver/PriorityDagIntraNodeSolver"
import {
  type PrecomputedIntraNodeRouteParams,
  precomputeIntraNodeRouteParams,
} from "../HighDensitySolver/precomputeIntraNodeRouteParams"
import { SingleLayerNoDifferentRootIntersectionsIntraNodeSolver } from "../HighDensitySolver/SingleLayerNoDifferentRootIntersectionsIntraNodeSolver"
import { SingleTransitionIntraNodeSolver } from "../HighDensitySolver/SingleTransitionIntraNodeSolver"
import { SingleTransitionThroughObstacleIntraNodeSolver } from "../HighDensitySolver/SingleTransitionThroughObstacleIntraNodeSolver"
import { SingleTransitionCrossingRouteSolver } from "../HighDensitySolver/TwoRouteHighDensitySolver/SingleTransitionCrossingRouteSolver"
import { TwoCrossingRoutesHighDensitySolver } from "../HighDensitySolver/TwoRouteHighDensitySolver/TwoCrossingRoutesHighDensitySolver"
import {
  type HyperParameterDef,
  HyperParameterSupervisorSolver,
  type SupervisedSolver,
} from "../HyperParameterSupervisorSolver"
import { createIntraNodeSegmentValidator } from "./createIntraNodeSegmentValidator"
import { HighDensitySolverA13WithDrcValidation } from "./HighDensitySolverA13WithDrcValidation"
import { MultiHeadPolyLineIntraNodeSolver3WithDrcValidation } from "./MultiHeadPolyLineIntraNodeSolver3WithDrcValidation"
import { repairDisconnectedSameRootPortPoints } from "./repairDisconnectedSameRootPortPoints"

// Match the existing six-ordering portfolio used by the other intra-node
// solver. The first ordering remains in the normal portfolio; the remaining
// orderings are introduced only after that portfolio spends its dynamically
// derived exploration budget or exhausts all of its candidates.
const ORDERING_SHUFFLE_SEEDS = Array.from({ length: 6 }, (_, seed) => seed)

type IntraNodePortfolioSolver =
  | IntraNodeRouteSolver
  | TwoCrossingRoutesHighDensitySolver
  | SingleTransitionCrossingRouteSolver
  | SingleTransitionIntraNodeSolver
  | SingleTransitionThroughObstacleIntraNodeSolver
  | SingleLayerNoDifferentRootIntersectionsIntraNodeSolver
  | HighDensitySolverA01
  | HighDensityA03Solver
  | HighDensitySolverA13

type PortfolioConstructorOptions = ConstructorParameters<
  typeof CachedIntraNodeRouteSolver
>[0] & {
  effort?: number
  enableNegotiatedSearch?: boolean
  gridSearchSegmentWork?: number
  gridSearchWorkScale?: number
  rejectOverlappingTerminals?: boolean
  fallbackToInvalidGeometryOnFailure?: boolean
  boardGeometry?: HighDensityBoardGeometry
  preservePhysicalGeometry?: boolean
  solutionValidator?: (routes: HighDensityIntraNodeRoute[]) => boolean
}

const STATIC_MAJOR_COMBINATIONS = [
  {
    FUTURE_CONNECTION_PROX_TRACE_PENALTY_FACTOR: 2,
    FUTURE_CONNECTION_PROX_VIA_PENALTY_FACTOR: 1,
    FUTURE_CONNECTION_PROXIMITY_VD: 10,
    MISALIGNED_DIST_PENALTY_FACTOR: 5,
  },
  {
    FUTURE_CONNECTION_PROX_TRACE_PENALTY_FACTOR: 1,
    FUTURE_CONNECTION_PROX_VIA_PENALTY_FACTOR: 0.5,
    FUTURE_CONNECTION_PROXIMITY_VD: 5,
    MISALIGNED_DIST_PENALTY_FACTOR: 2,
  },
  {
    FUTURE_CONNECTION_PROX_TRACE_PENALTY_FACTOR: 10,
    FUTURE_CONNECTION_PROX_VIA_PENALTY_FACTOR: 1,
    FUTURE_CONNECTION_PROXIMITY_VD: 5,
    MISALIGNED_DIST_PENALTY_FACTOR: 10,
    VIA_PENALTY_FACTOR_2: 1,
  },
]

const STATIC_POLYLINE_VARIANTS = [
  {
    MULTI_HEAD_POLYLINE_SOLVER: true,
    SEGMENTS_PER_POLYLINE: 6,
    BOUNDARY_PADDING: 0.05,
  },
  {
    MULTI_HEAD_POLYLINE_SOLVER: true,
    SEGMENTS_PER_POLYLINE: 6,
    BOUNDARY_PADDING: -0.05,
    ITERATION_PENALTY: 10000,
    MINIMUM_FINAL_ACCEPTANCE_GAP: 0.001,
  },
]

const arePortsOnSameNet = (
  pair: { left: PortPoint; right: PortPoint },
  connMap?: ConnectivityMap,
): boolean => {
  const leftRoot = pair.left.rootConnectionName ?? pair.left.connectionName
  const rightRoot = pair.right.rootConnectionName ?? pair.right.connectionName
  if (leftRoot === rightRoot) return true
  return Boolean(
    connMap?.areIdsConnected(
      pair.left.connectionName,
      pair.right.connectionName,
    ),
  )
}

const portsOverlapOnSameLayer = (
  pair: { left: PortPoint; right: PortPoint },
  context: { connMap?: ConnectivityMap; traceWidth: number },
): boolean => {
  if (pair.left.z !== pair.right.z) return false
  if (arePortsOnSameNet(pair, context.connMap)) return false
  const dist = Math.hypot(
    pair.left.x - pair.right.x,
    pair.left.y - pair.right.y,
  )
  return dist < context.traceWidth - 1e-6
}

const hasOverlappingUnrelatedTerminals = (
  ports: ReadonlyArray<PortPoint>,
  context: { connMap?: ConnectivityMap; traceWidth: number },
): boolean => {
  for (let i = 0; i < ports.length; i += 1) {
    const left = ports[i]!
    for (let j = i + 1; j < ports.length; j += 1) {
      const right = ports[j]!
      if (portsOverlapOnSameLayer({ left, right }, context)) return true
    }
  }
  return false
}

const isGridSearchPortfolioSolver = (solver: unknown): boolean => {
  if (solver instanceof HighDensitySolverA01) return true
  if (solver instanceof HighDensityA03Solver) return true
  return solver instanceof HighDensitySolverA13
}

const usesOutputAccessor = (
  solver: IntraNodePortfolioSolver,
): solver is
  | HighDensitySolverA01
  | HighDensityA03Solver
  | HighDensitySolverA13 => isGridSearchPortfolioSolver(solver)

const buildHyperParameterDefs = (
  priorityEligible: boolean,
): HyperParameterDef[] => [
  {
    name: "singleLayerNoDifferentRootIntersections",
    possibleValues: [{ SINGLE_LAYER_NO_DIFFERENT_ROOT_INTERSECTIONS: true }],
  },
  { name: "majorCombinations", possibleValues: STATIC_MAJOR_COMBINATIONS },
  {
    name: "orderings6",
    possibleValues: priorityEligible
      ? [{ SHUFFLE_SEED: 0, PRIORITY_DAG_FAMILY_SIZE: 6 }]
      : ORDERING_SHUFFLE_SEEDS.map((shuffleSeed) => ({
          SHUFFLE_SEED: shuffleSeed,
        })),
  },
  {
    name: "cellSizeFactor",
    possibleValues: [{ CELL_SIZE_FACTOR: 0.5 }, { CELL_SIZE_FACTOR: 1 }],
  },
  {
    name: "flipTraceAlignmentDirection",
    possibleValues: [{ FLIP_TRACE_ALIGNMENT_DIRECTION: true }],
  },
  {
    name: "noVias",
    possibleValues: [{ CELL_SIZE_FACTOR: 2, VIA_PENALTY_FACTOR_2: 10 }],
  },
  {
    name: "orderings50",
    possibleValues: priorityEligible
      ? [{ SHUFFLE_SEED: 0, PRIORITY_DAG_FAMILY_SIZE: 20 }]
      : Array.from({ length: 20 }, (_, i) => ({ SHUFFLE_SEED: 100 + i })),
  },
  { name: "throughObstacle", possibleValues: [{ THROUGH_OBSTACLE: true }] },
  {
    name: "closedFormSingleTrace",
    possibleValues: [{ CLOSED_FORM_SINGLE_TRANSITION: true }],
  },
  { name: "multiHeadPolyLine", possibleValues: STATIC_POLYLINE_VARIANTS },
  {
    name: "highDensityA01",
    possibleValues: [
      { HIGH_DENSITY_A01: true, SHUFFLE_SEED: ORDERING_SHUFFLE_SEEDS[0] },
    ],
  },
  { name: "highDensityA03", possibleValues: [{ HIGH_DENSITY_A03: true }] },
  {
    name: "highDensityA13",
    possibleValues: [{ HIGH_DENSITY_A13: true, SHUFFLE_SEED: 0 }],
  },
]

const recordPriorityEligibilityDiagnostics = (
  diagnostics: Record<string, number> | undefined,
  metrics: { priorityEligible: boolean; preflightWork: number },
): void => {
  if (!PriorityDagIntraNodeSolver.detailedWorkDiagnostics || !diagnostics) {
    return
  }
  diagnostics.priorityEligibilityCalls =
    (diagnostics.priorityEligibilityCalls ?? 0) + 1
  diagnostics.priorityEligibilityObservedWork =
    (diagnostics.priorityEligibilityObservedWork ?? 0) + metrics.preflightWork
  if (!metrics.priorityEligible) {
    diagnostics.priorityIneligiblePreflightWork =
      (diagnostics.priorityIneligiblePreflightWork ?? 0) + metrics.preflightWork
  }
}

/** Coordinates a fitness-scheduled portfolio of intra-node routing solvers. */
export class PortfolioSingleIntraNodeSolver extends HyperParameterSupervisorSolver<IntraNodePortfolioSolver> {
  override getSolverName(): string {
    return "PortfolioSingleIntraNodeSolver"
  }

  constructorParams: PortfolioConstructorOptions
  solvedRoutes: HighDensityIntraNodeRoute[] = []
  nodeWithPortPoints: NodeWithPortPoints
  connMap?: ConnectivityMap
  effort: number
  adaptiveSearchExpanded = false
  negotiatedSearchStarted = false
  readonly enableNegotiatedSearch: boolean
  readonly gridSearchSegmentWork: number
  readonly gridSearchWorkScale: number
  readonly rejectOverlappingTerminals: boolean
  private precomputedIntraNodeRouteParams?: PrecomputedIntraNodeRouteParams
  private nodeSegmentCount?: number
  private totalCandidateWork = 0
  private dynamicExpansionWorkBudget = 1
  private candidateWorkBySolver = new WeakMap<
    BaseSolver,
    { iterations: number; maxIterations: number }
  >()
  private readonly initialA01Orderings = new Set<string>()

  constructor(opts: PortfolioConstructorOptions) {
    super()
    this.nodeWithPortPoints = opts.nodeWithPortPoints
    this.connMap = opts.connMap
    this.constructorParams = opts
    const solutionValidator = opts.solutionValidator
    if (solutionValidator) {
      this.candidateValidator = (candidate): boolean =>
        solutionValidator(this.getCandidateRoutes(candidate))
    }
    this.effort = opts.effort ?? 1
    this.gridSearchSegmentWork = opts.gridSearchSegmentWork ?? 10_000
    this.gridSearchWorkScale = opts.gridSearchWorkScale ?? 1
    this.rejectOverlappingTerminals = opts.rejectOverlappingTerminals ?? false
    this.enableNegotiatedSearch = opts.enableNegotiatedSearch ?? false
    this.MAX_ITERATIONS = 20_000_000 * this.effort
    this.GREEDY_MULTIPLIER = 5
    this.MIN_SUBSTEPS = 100
    // Fixed terminals within an attempt cannot be separated by route ordering;
    // fail early so grow/shrink advances to a feasible geometric scale.
    if (
      this.rejectOverlappingTerminals &&
      hasOverlappingUnrelatedTerminals(this.nodeWithPortPoints.portPoints, {
        connMap: this.connMap,
        traceWidth: opts.traceWidth ?? 0.15,
      })
    ) {
      this.failed = true
      this.error =
        "Unrelated route terminals overlap at the requested trace width"
    }
  }

  private getSolvedSegmentCount(solver: unknown): number | null {
    const solvedConnectionsMap = (solver as any).solvedConnectionsMap
    if (!(solvedConnectionsMap instanceof Map)) return null
    let solvedSegmentCount = 0
    for (const routes of solvedConnectionsMap.values()) {
      if (Array.isArray(routes)) solvedSegmentCount += routes.length
    }
    return solvedSegmentCount
  }

  private getNodeSegmentCount(): number {
    this.nodeSegmentCount ??= Math.max(
      1,
      this.nodeWithPortPoints.portPointsInPairs?.length ??
        new Set(
          this.nodeWithPortPoints.portPoints.map(
            (portPoint) => portPoint.connectionName,
          ),
        ).size,
    )
    return this.nodeSegmentCount
  }

  private getCandidateProgress(solver: { progress: number }): number {
    if (solver instanceof HighDensitySolverA13) {
      if (solver.solved) return 1
      const connectionCount = solver.connections.length
      if (connectionCount === 0) return 0
      // A complete set of provisional paths still needs congestion negotiation.
      const routedFraction = solver.routedCount / connectionCount
      const conflictFreeFraction = Math.max(
        0,
        (solver.routedCount - solver.conflictCount) / connectionCount,
      )
      return Math.min(0.99, (routedFraction + conflictFreeFraction) / 2)
    }
    const solvedSegmentCount = this.getSolvedSegmentCount(solver)
    if (solvedSegmentCount !== null) {
      return Math.min(1, solvedSegmentCount / this.getNodeSegmentCount())
    }
    return Math.max(0, Math.min(1, solver.progress || 0))
  }

  private getGridSearchIterationBudget(): number {
    const node = this.nodeWithPortPoints
    const layerCount =
      node.availableZ?.length ??
      new Set(node.portPoints.map((point) => point.z)).size
    const states =
      Math.floor(node.width / 0.1) * Math.floor(node.height / 0.1) * layerCount
    // Avoid the external solvers' two-million-iteration floor on small grids,
    // while retaining room for interacting connections on crowded nodes.
    const budgetScale = layerCount > 2 ? this.gridSearchWorkScale : 1
    return Math.round(
      budgetScale *
        Math.max(
          150_000,
          (layerCount <= 2 ? 10_000 : this.gridSearchSegmentWork) *
            this.getNodeSegmentCount() ** 2,
          Math.round(
            states *
              (8 + 1.2 * Math.sqrt(this.getNodeSegmentCount())) *
              this.effort,
          ),
        ),
    )
  }

  getCombinationDefs() {
    return [
      ["throughObstacle"],
      ["singleLayerNoDifferentRootIntersections"],
      ["multiHeadPolyLine"],
      ["majorCombinations", "orderings6", "cellSizeFactor"],
      ["noVias"],
      ["orderings50"],
      ["flipTraceAlignmentDirection", "orderings6"],
      ["closedFormSingleTrace"],
      ["highDensityA01"],
      ["highDensityA03"],
      ...(this.enableNegotiatedSearch ? [["highDensityA13"]] : []),
    ]
  }

  private evaluatePriorityEligibility(): boolean {
    if (!this.constructorParams.priorityDagSearch) return false
    this.precomputedIntraNodeRouteParams ??= precomputeIntraNodeRouteParams(
      this.constructorParams,
    )
    const precomputed = this.precomputedIntraNodeRouteParams
    const groups = [...precomputed.connectionPointsByName.entries()].map(
      ([connectionName, points]) => ({
        connectionName,
        rootConnectionName:
          precomputed.rootConnectionNameByConnectionName.get(connectionName),
        points,
      }),
    )
    let preflightWork = 0
    const detailed = PriorityDagIntraNodeSolver.detailedWorkDiagnostics
    const priorityEligible =
      decomposePriorityTasks(groups, (_name, count = 1) => {
        if (detailed) preflightWork += count
      }) !== null
    recordPriorityEligibilityDiagnostics(
      this.constructorParams.priorityDiagnostics,
      { priorityEligible, preflightWork },
    )
    return priorityEligible
  }

  getHyperParameterDefs() {
    return buildHyperParameterDefs(this.evaluatePriorityEligibility())
  }

  /**
   * Some external solvers expose an idempotent setup phase that calculates
   * their natural iteration budget from the problem. Running setup here does
   * not advance the solver or give it preference in the portfolio.
   */
  private initializeCandidateBudget(solver: unknown) {
    // A13 already declares its search limit; allocate its grid only if selected.
    if (solver instanceof HighDensitySolverA13) return
    const setup = (solver as any).setup
    if (typeof setup === "function") setup.call(solver)
    if (
      solver instanceof HighDensitySolverA01 ||
      solver instanceof HighDensityA03Solver
    ) {
      solver.MAX_ITERATIONS = Math.min(
        solver.MAX_ITERATIONS,
        this.getGridSearchIterationBudget(),
      )
    }
  }

  private recomputeDynamicExpansionBudget(): void {
    this.dynamicExpansionWorkBudget = 1
    for (const { solver: candidate } of this.supervisedSolvers ?? []) {
      if (candidate instanceof HighDensitySolverA13) continue
      const limit =
        candidate instanceof PriorityDagIntraNodeSolver
          ? candidate.nativeCandidateIterationLimit
          : candidate.MAX_ITERATIONS
      this.dynamicExpansionWorkBudget = Math.max(
        this.dynamicExpansionWorkBudget,
        limit,
      )
    }
  }

  private refreshDynamicIterationLimit() {
    this.totalCandidateWork = 0
    this.dynamicExpansionWorkBudget = 1
    const remainingSupervisorIterations = (this.supervisedSolvers ?? []).reduce(
      (total, { solver }) => {
        // A13 negotiates route orders internally. Its larger budget must not
        // delay expansion of the existing A01 ordering search.
        if (!(solver instanceof HighDensitySolverA13)) {
          this.totalCandidateWork += solver.iterations
          const limit =
            solver instanceof PriorityDagIntraNodeSolver
              ? solver.nativeCandidateIterationLimit
              : solver.MAX_ITERATIONS
          this.dynamicExpansionWorkBudget = Math.max(
            this.dynamicExpansionWorkBudget,
            limit,
          )
          this.candidateWorkBySolver.set(solver, {
            iterations: solver.iterations,
            maxIterations: solver.MAX_ITERATIONS,
          })
        }
        if (solver.solved || solver.failed) return total
        const remainingCandidateIterations = Math.max(
          0,
          solver.MAX_ITERATIONS - solver.iterations + 1,
        )
        return (
          total + Math.ceil(remainingCandidateIterations / this.MIN_SUBSTEPS)
        )
      },
      0,
    )
    // Keep one supervisor step available to observe that the current
    // portfolio is exhausted and expand it before BaseSolver can fail.
    this.MAX_ITERATIONS = Math.max(
      this.iterations + 1,
      this.iterations + remainingSupervisorIterations,
    )
    this.stats.dynamicSupervisorIterationLimit = this.MAX_ITERATIONS
  }

  override initializeSolvers() {
    super.initializeSolvers()
    for (const { solver, hyperParameters } of this.supervisedSolvers ?? []) {
      this.initializeCandidateBudget(solver)
      if (hyperParameters.HIGH_DENSITY_A01) {
        this.initialA01Orderings.add(
          JSON.stringify(
            (solver as unknown as HighDensitySolverA01).unsolvedConnections,
          ),
        )
      }
    }
    this.refreshDynamicIterationLimit()
    this.stats.dynamicExpansionWorkBudget = this.dynamicExpansionWorkBudget
  }

  private addSupervisedCandidate(hyperParameters: Record<string, any>) {
    const solver = this.generateSolver(hyperParameters)
    this.initializeCandidateBudget(solver)
    if (hyperParameters.HIGH_DENSITY_A01) {
      // Different seeds can produce the exact same deterministic ordering.
      const ordering = JSON.stringify(
        (solver as unknown as HighDensitySolverA01).unsolvedConnections,
      )
      if (this.initialA01Orderings.has(ordering)) return
      this.initialA01Orderings.add(ordering)
    }
    const g = this.computeG(solver as IntraNodeRouteSolver)
    this.supervisedSolvers!.push({
      hyperParameters,
      solver,
      h: 0,
      g,
      f: g,
    })
  }

  private expandAdaptiveSearch() {
    if (this.adaptiveSearchExpanded) return
    this.adaptiveSearchExpanded = true
    for (const shuffleSeed of ORDERING_SHUFFLE_SEEDS.slice(1)) {
      this.addSupervisedCandidate({
        HIGH_DENSITY_A01: true,
        SHUFFLE_SEED: shuffleSeed,
      })
    }
    this.refreshDynamicIterationLimit()
    this.stats.adaptiveSearchExpanded = true
    this.stats.adaptiveSearchExpandedAtIteration = this.iterations
    this.stats.candidateWorkAtExpansion = this.totalCandidateWork
    this.stats.bestProgressAtExpansion = Math.max(
      0,
      ...(this.supervisedSolvers ?? []).map(({ solver }) =>
        this.getCandidateProgress(solver),
      ),
    )
  }

  private shouldExpandPortfolio(): boolean {
    if (this.adaptiveSearchExpanded) return false
    const expansionWorkBudget = this.dynamicExpansionWorkBudget
    this.stats.dynamicExpansionWorkBudget = expansionWorkBudget
    return this.totalCandidateWork >= expansionWorkBudget
  }

  private hasExhaustedInitialPortfolio(): boolean {
    if (this.adaptiveSearchExpanded) return false
    return !this.getSupervisedSolverWithBestFitness()
  }

  private canExpandAfterStep(): boolean {
    if (this.solved || this.failed) return false
    return this.shouldExpandPortfolio()
  }

  override _step() {
    if (!this.supervisedSolvers) this.initializeSolvers()
    if (this.hasExhaustedInitialPortfolio()) this.expandAdaptiveSearch()

    super._step()

    if (
      !this.negotiatedSearchStarted &&
      this.activeSubSolver instanceof HighDensitySolverA13
    ) {
      this.negotiatedSearchStarted = true
      this.stats.negotiatedSearchStartedAtIteration = this.iterations
    }
    if (this.canExpandAfterStep()) this.expandAdaptiveSearch()
  }

  private updateAccountedCandidateWork(solver: IntraNodeRouteSolver): void {
    const accountedWork = this.candidateWorkBySolver.get(solver)
    if (!accountedWork) return
    this.totalCandidateWork += solver.iterations - accountedWork.iterations
    accountedWork.iterations = solver.iterations
    if (accountedWork.maxIterations !== solver.MAX_ITERATIONS) {
      accountedWork.maxIterations = solver.MAX_ITERATIONS
      this.recomputeDynamicExpansionBudget()
    }
  }

  computeG(solver: IntraNodeRouteSolver): number {
    if (solver instanceof HighDensitySolverA13) {
      return solver.routingIterations / 1_000_000
    }
    // The supervisor advances one candidate before recomputing its fitness.
    // Account for that candidate's actual work without rescanning the portfolio.
    this.updateAccountedCandidateWork(solver)
    if (isGridSearchPortfolioSolver(solver)) {
      return (solver as any).iterations / 1_000_000
    }
    if (solver?.hyperParameters?.MULTI_HEAD_POLYLINE_SOLVER) {
      const penalty = solver.hyperParameters?.ITERATION_PENALTY ?? 0
      const segs = solver.hyperParameters.SEGMENTS_PER_POLYLINE! - 3
      return 1000 + (penalty + solver.iterations) / 10_000 + 10_000 * segs
    }
    return solver.iterations / 10_000
  }

  computeH(solver: IntraNodeRouteSolver): number {
    if (solver instanceof HighDensitySolverA13) {
      return 1 - this.getCandidateProgress(solver)
    }
    if (this.adaptiveSearchExpanded) {
      return 1 - this.getCandidateProgress(solver)
    }
    return 1 - (solver.progress || 0)
  }

  private createSingleLayerNoIntersectionsSolver(): IntraNodeRouteSolver {
    if (
      SingleLayerNoDifferentRootIntersectionsIntraNodeSolver.isApplicable(
        this.nodeWithPortPoints,
      )
    ) {
      return new SingleLayerNoDifferentRootIntersectionsIntraNodeSolver({
        nodeWithPortPoints: this.nodeWithPortPoints,
        traceWidth: this.constructorParams.traceWidth,
        viaDiameter: this.constructorParams.viaDiameter,
      }) as any
    }
    const ineligibleSolver = new IntraNodeRouteSolver({
      nodeWithPortPoints: this.nodeWithPortPoints,
      connMap: this.connMap,
      traceWidth: this.constructorParams.traceWidth,
      viaDiameter: this.constructorParams.viaDiameter,
      obstacleMargin: this.constructorParams.obstacleMargin,
      precomputedIntraNodeRouteParams: this.precomputedIntraNodeRouteParams,
    })
    ineligibleSolver.failed = true
    ineligibleSolver.error =
      "Single-layer no-different-root-intersection solver not applicable"
    return ineligibleSolver as any
  }

  private createHighDensityA13Solver(
    shuffleSeed: number,
    traceMargin: number,
  ): IntraNodeRouteSolver {
    const maxSearchIterations = Math.max(
      1,
      Math.round(50_000_000 * this.effort),
    )
    const viaDiameter = this.constructorParams.viaDiameter ?? 0.3
    const solver = new HighDensitySolverA13WithDrcValidation({
      obstacles: this.constructorParams.obstacles ?? [],
      boardGeometry: this.constructorParams.boardGeometry,
      connMap: this.connMap,
      layerCount: this.constructorParams.layerCount ?? 2,
      nodeWithPortPoints: this.nodeWithPortPoints,
      cellSizeMm: 0.1,
      viaDiameter,
      viaMinDistFromBorder: viaDiameter / 2,
      traceThickness: this.constructorParams.traceWidth ?? 0.15,
      traceMargin,
      // Use the optimized kernel in batches; fitness accounts for search work.
      stepMultiplier: 1000,
      maxSearchIterations,
      maxRounds: Math.max(1, Math.round(200 * this.effort)),
      hyperParameters: { shuffleSeed },
    })
    solver.MAX_ITERATIONS = maxSearchIterations * 2
    return solver as any
  }

  private createHighDensityA03Solver(
    hyperParameters: any,
    geometrySpec: { preservePhysicalGeometry: boolean; traceMargin: number },
  ): IntraNodeRouteSolver {
    const traceThickness = geometrySpec.preservePhysicalGeometry
      ? (this.constructorParams.traceWidth ?? 0.15)
      : 0.1
    let staticSegmentValidator: StaticSegmentValidator | undefined
    const fixedHdRoutes = this.constructorParams.fixedHdRoutes
    if (geometrySpec.preservePhysicalGeometry && fixedHdRoutes?.length) {
      staticSegmentValidator = createIntraNodeSegmentValidator({
        fixedHdRoutes,
        connMap: this.connMap ?? new ConnectivityMap({}),
        layerCount: this.constructorParams.layerCount ?? 2,
        clearance: this.constructorParams.obstacleMargin ?? 0.1,
        allowBlindAndBuriedVias: this.constructorParams.allowBlindAndBuriedVias,
      })
    }
    const viaDiameter = this.constructorParams.viaDiameter ?? 0.3
    return new HighDensityA03Solver({
      nodeWithPortPoints: this.nodeWithPortPoints,
      highResolutionCellSize: 0.1,
      highResolutionCellThickness: 8,
      lowResolutionCellSize: 0.4,
      staticSegmentValidator,
      viaDiameter,
      viaMinDistFromBorder: viaDiameter / 2,
      traceMargin: geometrySpec.traceMargin,
      traceThickness,
      effort: this.effort,
      hyperParameters,
    }) as any
  }

  private createGridSearchSolver(
    hyperParameters: any,
    geometrySpec: { preservePhysicalGeometry: boolean; traceMargin: number },
  ): IntraNodeRouteSolver | undefined {
    if (hyperParameters.HIGH_DENSITY_A13) {
      return this.createHighDensityA13Solver(
        hyperParameters.SHUFFLE_SEED ?? 0,
        geometrySpec.traceMargin,
      )
    }
    if (hyperParameters.HIGH_DENSITY_A01) {
      const viaDiameter = this.constructorParams.viaDiameter ?? 0.3
      return new HighDensitySolverA01({
        nodeWithPortPoints: this.nodeWithPortPoints,
        cellSizeMm: 0.1,
        viaDiameter,
        viaMinDistFromBorder: viaDiameter / 2,
        traceMargin: geometrySpec.traceMargin,
        traceThickness: this.constructorParams.traceWidth ?? 0.15,
        effort: this.effort,
        hyperParameters: { shuffleSeed: hyperParameters.SHUFFLE_SEED ?? 0 },
      }) as any
    }
    if (hyperParameters.HIGH_DENSITY_A03) {
      return this.createHighDensityA03Solver(hyperParameters, geometrySpec)
    }
    return undefined
  }

  private shouldValidateSpilledPolyLines(
    hyperParameters: any,
    preservePhysicalGeometry: boolean,
  ): boolean {
    const boundaryPadding = hyperParameters.BOUNDARY_PADDING ?? 0
    if (boundaryPadding >= 0) return false
    if (this.constructorParams.fallbackToInvalidGeometryOnFailure) return false
    if (this.constructorParams.solutionValidator) return false
    if ((this.constructorParams.obstacles?.length ?? 0) === 0) return false
    const rawScale = this.constructorParams.priorityCoordinateScale ?? 1
    const scale = preservePhysicalGeometry ? 1 : rawScale
    const width = this.nodeWithPortPoints.width / scale
    const height = this.nodeWithPortPoints.height / scale
    const viaDiameter = this.constructorParams.viaDiameter ?? 0.3
    if (Math.min(width, height) < viaDiameter - 1e-6) return false
    // When both axes sit below 2 * (viaDiameter + BOUNDARY_PADDING), X and Y
    // wall-force intervals invert in MultiHeadPolyLineIntraNodeSolver2.
    return Math.max(width, height) < 2 * (viaDiameter + boundaryPadding) - 1e-6
  }

  private createMultiHeadPolyLineSolver(
    hyperParameters: any,
    geometrySpec: { preservePhysicalGeometry: boolean; traceMargin: number },
  ): IntraNodeRouteSolver {
    if (
      this.shouldValidateSpilledPolyLines(
        hyperParameters,
        geometrySpec.preservePhysicalGeometry,
      )
    ) {
      const scale = this.constructorParams.priorityCoordinateScale ?? 1
      const coordinateScale = geometrySpec.preservePhysicalGeometry ? 1 : scale
      const boardMetalScale = geometrySpec.preservePhysicalGeometry ? scale : 1
      const inferredLayers = Math.max(
        2,
        ...(this.nodeWithPortPoints.availableZ ?? [0, 1]).map((z) => z + 1),
      )
      return new MultiHeadPolyLineIntraNodeSolver3WithDrcValidation({
        nodeWithPortPoints: this.nodeWithPortPoints,
        connMap: this.connMap,
        hyperParameters,
        viaDiameter: this.constructorParams.viaDiameter,
        obstacles: this.constructorParams.obstacles ?? [],
        layerCount: this.constructorParams.layerCount ?? inferredLayers,
        boardTraceThickness: this.constructorParams.traceWidth ?? 0.15,
        boardTraceMargin: geometrySpec.traceMargin,
        viaToPadClearance: Math.min(
          geometrySpec.traceMargin,
          0.1 * boardMetalScale,
        ),
        coordinateScale,
        allowBlindAndBuriedVias: this.constructorParams.allowBlindAndBuriedVias,
        boardGeometry: this.constructorParams.boardGeometry,
      }) as any
    }
    return new MultiHeadPolyLineIntraNodeSolver3({
      nodeWithPortPoints: this.nodeWithPortPoints,
      connMap: this.connMap,
      hyperParameters,
      viaDiameter: this.constructorParams.viaDiameter,
    }) as any
  }

  private createSpecialGeometrySolver(
    hyperParameters: any,
  ): IntraNodeRouteSolver | undefined {
    if (hyperParameters.CLOSED_FORM_TWO_TRACE_SAME_LAYER) {
      return new TwoCrossingRoutesHighDensitySolver({
        nodeWithPortPoints: this.nodeWithPortPoints,
        viaDiameter: this.constructorParams.viaDiameter,
      }) as any
    }
    if (hyperParameters.CLOSED_FORM_TWO_TRACE_TRANSITION_CROSSING) {
      return new SingleTransitionCrossingRouteSolver({
        nodeWithPortPoints: this.nodeWithPortPoints,
        viaDiameter: this.constructorParams.viaDiameter,
      }) as any
    }
    if (hyperParameters.CLOSED_FORM_SINGLE_TRANSITION) {
      return new SingleTransitionIntraNodeSolver({
        nodeWithPortPoints: this.nodeWithPortPoints,
        viaDiameter: this.constructorParams.viaDiameter,
      }) as any
    }
    if (hyperParameters.THROUGH_OBSTACLE) {
      return new SingleTransitionThroughObstacleIntraNodeSolver({
        nodeWithPortPoints: this.nodeWithPortPoints,
        obstacles: this.constructorParams.obstacles,
        connMap: this.connMap,
        layerCount: this.constructorParams.layerCount,
        viaDiameter: this.constructorParams.viaDiameter,
        traceThickness: this.constructorParams.traceWidth,
      }) as any
    }
    return undefined
  }

  private resolveGeometrySpec(): {
    preservePhysicalGeometry: boolean
    traceMargin: number
  } {
    const preservePhysicalGeometry =
      this.constructorParams.preservePhysicalGeometry ??
      Boolean(this.constructorParams.fixedHdRoutes?.length)
    const traceMargin = preservePhysicalGeometry
      ? (this.constructorParams.obstacleMargin ?? 0.15)
      : 0.1
    return { preservePhysicalGeometry, traceMargin }
  }

  generateSolver(hyperParameters: any): IntraNodeRouteSolver {
    // Each grow/shrink attempt owns a distinct node and portfolio. Keep this
    // shared data local so later attempts and caller edits are recomputed.
    this.precomputedIntraNodeRouteParams ??= precomputeIntraNodeRouteParams(
      this.constructorParams,
    )
    if (hyperParameters.SINGLE_LAYER_NO_DIFFERENT_ROOT_INTERSECTIONS) {
      return this.createSingleLayerNoIntersectionsSolver()
    }
    const geometrySpec = this.resolveGeometrySpec()
    const gridSolver = this.createGridSearchSolver(
      hyperParameters,
      geometrySpec,
    )
    if (gridSolver) return gridSolver
    const specialSolver = this.createSpecialGeometrySolver(hyperParameters)
    if (specialSolver) return specialSolver
    if (hyperParameters.MULTI_HEAD_POLYLINE_SOLVER) {
      return this.createMultiHeadPolyLineSolver(hyperParameters, geometrySpec)
    }
    if (hyperParameters.PRIORITY_DAG_FAMILY_SIZE) {
      return new PriorityDagIntraNodeSolver({
        ...this.constructorParams,
        hyperParameters,
        priorityFamilySize: hyperParameters.PRIORITY_DAG_FAMILY_SIZE,
        precomputedIntraNodeRouteParams: this.precomputedIntraNodeRouteParams,
      })
    }
    return new CachedIntraNodeRouteSolver({
      ...this.constructorParams,
      hyperParameters,
      precomputedIntraNodeRouteParams: this.precomputedIntraNodeRouteParams,
    })
  }

  private getCandidateRoutes(
    solver: SupervisedSolver<IntraNodePortfolioSolver>,
  ): HighDensityIntraNodeRoute[] {
    const candidateSolver = solver.solver
    const routes = usesOutputAccessor(candidateSolver)
      ? candidateSolver.getOutput()
      : candidateSolver.solvedRoutes
    const routesWithRootConnectionNames = routes.map((route) => {
      const matchingPortPoint = this.nodeWithPortPoints.portPoints.find(
        (p) => p.connectionName === route.connectionName,
      )
      if (!matchingPortPoint?.rootConnectionName) return route
      return {
        ...route,
        rootConnectionName: matchingPortPoint.rootConnectionName,
      }
    })
    return repairDisconnectedSameRootPortPoints(
      routesWithRootConnectionNames,
      this.nodeWithPortPoints,
    )
  }

  onSolve(solver: SupervisedSolver<IntraNodePortfolioSolver>): void {
    this.solvedRoutes = this.getCandidateRoutes(solver)
  }
}
