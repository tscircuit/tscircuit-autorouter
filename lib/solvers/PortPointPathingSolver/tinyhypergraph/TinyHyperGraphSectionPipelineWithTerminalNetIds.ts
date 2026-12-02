import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { BaseSolver } from "lib/solvers/BaseSolver"
import {
  type TinyHyperGraphSectionPipelineInput,
  TinyHyperGraphSectionPipelineSolver,
  TinyHyperGraphSectionSolver,
  TinyHyperGraphSolver,
} from "tiny-hypergraph/lib/index"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import { SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments } from "tiny-hypergraph/lib/prepared/SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments"
import {
  type LoadedTinyGraph,
  getTinyHyperGraphPipelineMaxIterations,
} from "./buildSerializedTinyGraph"
import {
  DUPLICATE_PORT_TRAVERSAL_PENALTY,
  configureLoadedTinyGraph,
  configureLoadedTinySolverStage,
} from "./configureLoadedTinyGraph"
import { getSerializedPreloadedTraceStats } from "./serializePreloadedTraceAssignments"

export { DUPLICATE_PORT_TRAVERSAL_PENALTY }

export type TinyPipelineRoutingMode = {
  useSelectiveReripRouting: boolean
  usePreparedPortPointRouting?: boolean
}

const DEFAULT_CRAMPED_PORT_TRAVERSAL_PENALTY = 150

/**
 * Extends the tiny-hypergraph section pipeline so synthetic terminal net
 * ownership, preloaded copper port reservations, and port traversal penalties
 * remain synchronized across every loaded sub-solver stage.
 */
export class TinyHyperGraphSectionPipelineWithTerminalNetIds extends TinyHyperGraphSectionPipelineSolver {
  private configuredSolvers = new WeakSet<BaseSolver>()
  duplicatePortPenaltyCount = 0
  metadataPortPenaltyCount = 0
  crampedPortPenaltyCount = 0
  preloadedPortCount = 0
  preloadedFixedSegmentCount = 0
  readonly crampedPortTraversalPenalty: number
  readonly useSelectiveReripRouting: boolean

  constructor(
    inputProblem: TinyHyperGraphSectionPipelineInput,
    routingMode: TinyPipelineRoutingMode,
  ) {
    super(inputProblem)
    this.useSelectiveReripRouting = routingMode.useSelectiveReripRouting
    this.crampedPortTraversalPenalty = DEFAULT_CRAMPED_PORT_TRAVERSAL_PENALTY
    const preloadedStats = getSerializedPreloadedTraceStats(
      inputProblem.serializedHyperGraph,
    )
    this.preloadedPortCount = preloadedStats.preloadedPortCount
    this.preloadedFixedSegmentCount = preloadedStats.preloadedAssignmentCount
    if (routingMode.useSelectiveReripRouting) {
      const solveGraphStep = this.pipelineDef.find(
        (pipelineStep) => pipelineStep.solverName === "solveGraph",
      )
      if (!solveGraphStep) {
        throw new Error(
          "Tiny hypergraph pipeline is missing the solveGraph stage",
        )
      }
      solveGraphStep.solverClass = routingMode.usePreparedPortPointRouting
        ? PreparedPortPointRoutingSolver
        : SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments
    }
    this.MAX_ITERATIONS = getTinyHyperGraphPipelineMaxIterations(inputProblem)
  }

  override loadHyperGraph(serializedHyperGraph: SerializedHyperGraph) {
    const loaded = super.loadHyperGraph(serializedHyperGraph)
    const penalties = configureLoadedTinyGraph(loaded, {
      serializedHyperGraph: this.inputProblem.serializedHyperGraph,
      crampedPortTraversalPenalty: this.crampedPortTraversalPenalty,
    })
    this.metadataPortPenaltyCount = Math.max(
      this.metadataPortPenaltyCount,
      penalties.metadataPortPenaltyCount,
    )
    this.duplicatePortPenaltyCount = Math.max(
      this.duplicatePortPenaltyCount,
      penalties.duplicatePortPenaltyCount,
    )
    this.crampedPortPenaltyCount = Math.max(
      this.crampedPortPenaltyCount,
      penalties.crampedPortPenaltyCount,
    )
    return loaded
  }

  override _step(): void {
    super._step()
    this.configureSolver(this.activeSubSolver)
  }

  override getInitialVisualizationSolver() {
    if (this.useSelectiveReripRouting && !this.initialVisualizationSolver) {
      const { topology, problem } = this.loadHyperGraph(
        this.inputProblem.serializedHyperGraph,
      )
      this.initialVisualizationSolver =
        new SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments(
          topology,
          problem,
          this.getSolveGraphOptions(),
        )
    }
    const solver = super.getInitialVisualizationSolver()
    this.configureSolver(solver)
    return solver
  }

  getSolvedTinySolver(): TinyHyperGraphSolver {
    const optimizeSectionSolver =
      this.getSolver<TinyHyperGraphSectionSolver>("optimizeSection")
    if (optimizeSectionSolver?.solved && !optimizeSectionSolver.failed) {
      return optimizeSectionSolver.getSolvedSolver()
    }
    const solveGraphSolver = this.getSolver<TinyHyperGraphSolver>("solveGraph")
    if (solveGraphSolver?.solved && !solveGraphSolver.failed) {
      return solveGraphSolver
    }
    throw new Error(
      "TinyHyperGraph section pipeline does not have a solved graph",
    )
  }

  private configureSolver(solver?: BaseSolver | null): void {
    if (!solver || this.configuredSolvers.has(solver)) {
      return
    }
    if (
      solver instanceof TinyHyperGraphSectionSolver ||
      solver instanceof TinyHyperGraphSolver
    ) {
      configureLoadedTinySolverStage(solver as typeof solver & LoadedTinyGraph)
    }
    this.configuredSolvers.add(solver)
  }
}
