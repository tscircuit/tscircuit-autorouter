import { FindClearancePathSolver } from "@tscircuit/repair04"
import {
  PlanarViaPairRemovalSolver,
  TraceSimplificationSolver,
  UselessViaRemovalSolver,
} from "@tscircuit/trace-simplification-solver"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type { SimpleRouteJson } from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"

type CleanupCost = { vias: number; points: number }
type CleanupParams = {
  config: ConstructorParameters<typeof TraceSimplificationSolver>[0]
  effort: number
  viaRemovalPasses?: 1 | 2
  planarViaCleanup?: {
    srj: SimpleRouteJson
    targetViaCount: number
    viaHoleDiameter: number
  }
  getCost: (routes: HighDensityRoute[]) => CleanupCost
  isValid: (
    routes: HighDensityRoute[],
    beforeWidthChange?: HighDensityRoute[],
  ) => boolean
  refineTraceWidths?: (routes: HighDensityRoute[]) => HighDensityRoute[]
}

/** Post-repair cleanup commits only valid improvements, including at default effort. */
export class Pipeline9EffortCleanupSolver extends BaseSolver {
  bestRoutes: HighDensityRoute[]
  bestCost: CleanupCost
  completedPasses = 0
  readonly cleanupPasses: number
  simplifier?: TraceSimplificationSolver
  viaRemovalSolver?: UselessViaRemovalSolver
  planarViaRemoval?: PlanarViaPairRemovalSolver
  readonly params: CleanupParams

  constructor(params: CleanupParams) {
    super()
    this.params = params
    this.bestRoutes = structuredClone([...params.config.hdRoutes])
    this.bestCost = params.getCost(this.bestRoutes)
    this.cleanupPasses =
      params.effort <= 1
        ? (params.viaRemovalPasses ?? 1)
        : Math.ceil(2 * params.effort)
    this.MAX_ITERATIONS = 100e6 * Math.max(1, this.cleanupPasses)
    if (params.effort <= 1) {
      // Path sampling already ran before repair. Only revisit removable vias
      // at default effort; repeated path and crossing searches are expensive.
      this.viaRemovalSolver = this.createViaRemovalSolver()
      return
    }
    this.simplifier = new TraceSimplificationSolver({
      ...params.config,
      enableRoutedTraceDetours: true,
      hdRoutes: structuredClone(this.bestRoutes),
    })
    // Pre-repair path simplification has already reduced the route points.
    // Enable geometry shortcuts from the first post-repair pass.
    this.simplifier.simplificationPipelineLoops = 2
    this.simplifier.MAX_SIMPLIFICATION_PIPELINE_LOOPS = 2 + this.cleanupPasses
    this.simplifier.MAX_ITERATIONS = this.MAX_ITERATIONS
  }

  private createViaRemovalSolver(): UselessViaRemovalSolver {
    const config = this.params.config
    const solver = new UselessViaRemovalSolver({
      unsimplifiedHdRoutes: structuredClone(this.bestRoutes),
      otherHdRoutes: config.otherHdRoutes,
      obstacles: [...config.obstacles],
      colorMap: config.colorMap,
      layerCount: config.layerCount,
      connMap: config.connMap,
      outline: config.outline ? [...config.outline] : undefined,
      geometryShortcutTraceMargin: 0.1,
      geometryShortcutObstacleMargin: config.minTraceToPadEdgeClearance ?? 0.15,
      enableGeometryShortcuts: true,
      enableRoutedTraceDetours: true,
      enableObstacleDetourShortcuts: config.enableCrossingViaReduction,
      preserveRouteEndpoints: config.preserveRouteEndpoints,
      terminalLayerIndicesByPcbPortId: config.terminalLayerIndicesByPcbPortId,
    })
    solver.MAX_ITERATIONS = this.MAX_ITERATIONS
    return solver
  }

  override _step(): void {
    if (this.planarViaRemoval) {
      this.planarViaRemoval.step()
      if (this.planarViaRemoval.failed) {
        this.failed = true
        this.error = this.planarViaRemoval.error
      } else if (this.planarViaRemoval.solved) {
        const candidate = this.planarViaRemoval.getOutput()
        const cost = this.params.getCost(candidate)
        if (cost.vias < this.bestCost.vias) {
          this.bestRoutes = candidate
          this.bestCost = cost
        }
        this.finish()
      }
      return
    }
    if (this.viaRemovalSolver) {
      const remover = this.viaRemovalSolver
      remover.step()
      if (remover.failed) {
        this.failed = true
        this.error = remover.error
        return
      }
      if (!remover.solved) return
      const candidate = remover.getOptimizedHdRoutes()
      if (!candidate) throw new Error("Via removal has no output")
      const cost = this.params.getCost(candidate)
      // Validate once, after the complete via pass, rather than after every
      // phase of multiple full simplification loops.
      const improves =
        cost.vias < this.bestCost.vias && this.params.isValid(candidate)
      if (improves) {
        this.bestRoutes = structuredClone(candidate)
        this.bestCost = cost
      }
      this.completedPasses++
      // Earlier removals can unblock a different route on the next sweep.
      // Reserve that extra work for repairs that introduced new vias, and
      // stop as soon as a complete sweep produces no valid improvement.
      if (improves && this.completedPasses < this.cleanupPasses) {
        this.viaRemovalSolver = this.createViaRemovalSolver()
        return
      }
      this.startPlanarViaRemoval()
      return
    }
    const simplifier = this.simplifier
    if (!simplifier) throw new Error("Cleanup has no active simplifier")
    const previousPhase = simplifier.currentPhase
    const previousLoops = simplifier.simplificationPipelineLoops
    simplifier.step()
    if (simplifier.failed) {
      this.failed = true
      this.error = simplifier.error
      return
    }
    const completedPasses = simplifier.simplificationPipelineLoops - 2
    this.completedPasses = completedPasses
    // Keep legal via reductions before a later path pass can invalidate them.
    if (
      simplifier.currentPhase !== previousPhase ||
      simplifier.simplificationPipelineLoops !== previousLoops
    ) {
      const candidate = simplifier.simplifiedHdRoutes
      const cost = this.params.getCost(candidate)
      const improves =
        cost.vias < this.bestCost.vias ||
        (cost.vias === this.bestCost.vias && cost.points < this.bestCost.points)
      if (improves && this.params.isValid(candidate)) {
        this.bestRoutes = structuredClone(candidate)
        this.bestCost = cost
      }
    }
    if (simplifier.solved) this.startPlanarViaRemoval()
  }

  private startPlanarViaRemoval(): void {
    const cleanup = this.params.planarViaCleanup
    if (
      !cleanup ||
      this.bestCost.vias <= cleanup.targetViaCount ||
      cleanup.srj.allowBlindAndBuriedVias ||
      cleanup.srj.differentialPairs?.length ||
      cleanup.srj.buses?.length
    ) {
      this.finish()
      return
    }
    // Fixed copper is already normalized and included in each search's routes.
    const srj = { ...cleanup.srj, traces: undefined }
    this.planarViaRemoval = new PlanarViaPairRemovalSolver({
      bounds: srj.bounds,
      outline: srj.outline,
      minBoardEdgeClearance: srj.minBoardEdgeClearance ?? 0,
      targetViaCount: cleanup.targetViaCount,
      routes: this.bestRoutes,
      fixedRoutes: this.params.config.otherHdRoutes ?? [],
      isValid: this.params.isValid,
      createPathSearch: (input) =>
        new FindClearancePathSolver({
          ...input,
          srj,
          viaHoleDiameter: cleanup.viaHoleDiameter,
          traceClearance:
            srj.minTraceToPadEdgeClearance ??
            RELAXED_DRC_OPTIONS.traceClearance,
          viaClearance:
            srj.minPadEdgeToPadEdgeClearance ??
            RELAXED_DRC_OPTIONS.viaClearance,
          gridSize: 0.1,
          heuristicWeight: 1.5,
        }),
    })
  }

  private finish(): void {
    if (this.params.refineTraceWidths) {
      const refined = this.params.refineTraceWidths(this.bestRoutes)
      if (
        refined !== this.bestRoutes &&
        this.params.isValid(refined, this.bestRoutes)
      ) {
        this.bestRoutes = refined
        this.bestCost = this.params.getCost(refined)
      }
    }
    this.solved = true
  }

  getOutput(): HighDensityRoute[] {
    if (!this.solved) throw new Error("Cleanup is not complete")
    return this.bestRoutes
  }
}
