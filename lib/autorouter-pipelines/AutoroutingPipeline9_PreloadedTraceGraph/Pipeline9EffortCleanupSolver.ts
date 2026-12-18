import {
  MultiSimplifiedPathSolver,
  TraceSimplificationSolver,
  UselessViaRemovalSolver,
} from "@tscircuit/trace-simplification-solver"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type { HighDensityRoute } from "lib/types/high-density-types"

type CleanupCost = { vias: number; points: number }
type CleanupParams = {
  config: ConstructorParameters<typeof TraceSimplificationSolver>[0]
  effort: number
  viaRemovalPasses?: 1 | 2
  getCost: (routes: HighDensityRoute[]) => CleanupCost
  isValid: (routes: HighDensityRoute[]) => boolean
  refineTraceWidths?: (routes: HighDensityRoute[]) => HighDensityRoute[]
}

/** Board-world XY in mm, +X right and +Y up. Match the default PCB style
 * check: only wires longer than 5 mm and over 4 degrees from 45-degree headings. */
function hasLongOddAngle(route: HighDensityRoute): boolean {
  for (let index = 1; index < route.route.length; index++) {
    const start = route.route[index - 1]!
    const end = route.route[index]!
    if (start.z !== end.z || Math.hypot(end.x - start.x, end.y - start.y) <= 5)
      continue
    const heading =
      (Math.atan2(end.y - start.y, end.x - start.x) * 180) / Math.PI
    if (Math.abs(heading - Math.round(heading / 45) * 45) > 4) return true
  }
  return false
}

/** Post-repair cleanup commits only valid improvements, including at default effort. */
export class Pipeline9EffortCleanupSolver extends BaseSolver {
  bestRoutes: HighDensityRoute[]
  bestCost: CleanupCost
  completedPasses = 0
  readonly cleanupPasses: number
  simplifier?: TraceSimplificationSolver
  viaRemovalSolver?: UselessViaRemovalSolver
  pathSimplifier?: MultiSimplifiedPathSolver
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
      // Path sampling already ran before repair. Revisit removable vias here;
      // finish() only resamples paths whose repair left a long odd-angle wire.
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
    if (this.pathSimplifier) {
      const simplifier = this.pathSimplifier
      simplifier.step()
      if (simplifier.failed) {
        this.failed = true
        this.error = simplifier.error
        return
      }
      if (!simplifier.solved) return
      let refinedIndex = 0
      const candidate = this.bestRoutes.map((route) => {
        if (!hasLongOddAngle(route)) return route
        const simplified = simplifier.simplifiedHdRoutes[refinedIndex++]!
        const points = [...simplified.route]
        for (const index of [0, points.length - 1]) {
          const expected = index === 0 ? route.route[0]! : route.route.at(-1)!
          const actual = points[index]!
          if (
            actual.z !== expected.z ||
            Math.hypot(actual.x - expected.x, actual.y - expected.y) > 1e-6
          ) {
            throw new Error("Path cleanup changed a fixed route endpoint")
          }
          // The path sampler preserves geometry; keep authoritative port and
          // endpoint-width metadata when its final sample is newly allocated.
          points[index] = { ...actual, ...expected }
        }
        return { ...simplified, route: points }
      })
      if (
        candidate.filter(hasLongOddAngle).length <
          this.bestRoutes.filter(hasLongOddAngle).length &&
        this.params.isValid(candidate)
      ) {
        this.bestRoutes = candidate
        this.bestCost = this.params.getCost(candidate)
      }
      this.finish()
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
      this.finish()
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
    if (simplifier.solved) this.finish()
  }

  private finish(): void {
    if (!this.pathSimplifier) {
      const routesToRefine = this.bestRoutes.filter(hasLongOddAngle)
      if (routesToRefine.length > 0) {
        const config = this.params.config
        this.pathSimplifier = new MultiSimplifiedPathSolver({
          unsimplifiedHdRoutes: structuredClone(routesToRefine),
          otherHdRoutes: [
            ...(config.otherHdRoutes ?? []),
            ...this.bestRoutes.filter((route) => !hasLongOddAngle(route)),
          ],
          obstacles: [...config.obstacles],
          connMap: config.connMap,
          colorMap: { ...config.colorMap },
          outline: config.outline ? [...config.outline] : undefined,
          minTraceToHoleEdgeClearance: config.minTraceToHoleEdgeClearance,
          minBoardEdgeClearance: config.minBoardEdgeClearance,
          useTraceWidthAwareClearance: true,
        })
        return
      }
    }
    if (this.params.refineTraceWidths) {
      const refined = this.params.refineTraceWidths(this.bestRoutes)
      if (refined !== this.bestRoutes) {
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
