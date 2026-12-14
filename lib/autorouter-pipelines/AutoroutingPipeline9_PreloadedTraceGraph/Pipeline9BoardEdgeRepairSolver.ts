import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type { SimpleRouteConnection, SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { convertHdRoutesToSimplifiedPcbTraces } from "lib/utils/convertHdRoutesToSimplifiedPcbTraces"
import { convertSrjToGraphicsObject } from "lib/utils/convertSrjToGraphicsObject"
import { getPipeline9BoundedRepairBudget } from "./applyPipeline9BoundedRegionalRepairs"
import { Pipeline9BoundedRegionalRepairSolver } from "./Pipeline9BoundedRegionalRepairSolver"
import type { Pipeline9RegionalRepairContext } from "./Pipeline9JointDrcRepairSolver"
import { getPipeline9DrcErrors } from "./pipeline9JointDrcRepairUtils"

type BoardEdgeRepairParams = {
  routes: HighDensityRoute[]
  context: Pipeline9RegionalRepairContext | undefined
  originalSrj: SimpleRouteJson
  newConnections: SimpleRouteConnection[]
  connMap: ConnectivityMap
  viaHoleDiameter: number
  effort: number
}

/** Reopen a region for any remaining reference board-edge finding. */
export class Pipeline9BoardEdgeRepairSolver extends BaseSolver {
  declare activeSubSolver?: Pipeline9BoundedRegionalRepairSolver
  override stats = {
    attempted: false,
    accepted: false,
    addedViaCount: 0,
    pathSearchNodeCount: 0,
  }
  private routes: HighDensityRoute[]

  constructor(readonly params: BoardEdgeRepairParams) {
    super()
    this.routes = params.routes
  }

  override getConstructorParams(): [BoardEdgeRepairParams] {
    return [this.params]
  }

  override _step(): void {
    const { context, originalSrj, newConnections } = this.params
    // Preloaded sections have separate ownership in joint and exact repair.
    // The regional solver operates on complete, mutable routes only.
    if (!context || originalSrj.traces?.length) {
      this.solved = true
      return
    }
    const solver = this.activeSubSolver
    if (!solver) {
      const errors = getPipeline9DrcErrors(context.drcEvaluator, this.routes)
      const hasEdgeViolation = errors.some(
        (error) => typeof error.minimum_board_edge_clearance === "number",
      )
      if (!hasEdgeViolation) {
        this.solved = true
        return
      }
      this.stats.attempted = true
      this.activeSubSolver = new Pipeline9BoundedRegionalRepairSolver({
        originalSrj: {
          ...originalSrj,
          connections: [...originalSrj.connections, ...newConnections],
        },
        // The projected layout leaves room for neighboring traces to swap lanes.
        // Keep the joint result intact until its replacement passes all checks.
        routes: context.projectedRoutes,
        connMap: this.params.connMap,
        viaHoleDiameter: this.params.viaHoleDiameter,
        syntheticConnectionNames: context.syntheticConnectionNames,
        prioritizeConflictedRoutes: context.prioritizeConflictedRoutes,
        drcEvaluator: context.drcEvaluator,
        budget: getPipeline9BoundedRepairBudget(
          this.routes.length,
          errors.length,
          this.params.effort,
        ),
        useBoardEdgeClearanceSearch: true,
      })
      return
    }

    solver.step()
    this.MAX_ITERATIONS = solver.MAX_ITERATIONS + 1
    this.progress = solver.progress
    if (solver.failed) {
      this.failed = true
      this.error = solver.error
      return
    }
    if (!solver.solved) return

    const result = solver.getResult()
    this.stats.pathSearchNodeCount = result.pathSearchNodeCount
    if (
      result.publishedDrcIssueCount === 0 &&
      context.traceContactGuard.getNewContactPairs(result.routes).length === 0
    ) {
      this.stats.accepted = true
      this.stats.addedViaCount =
        result.routes.reduce((sum, route) => sum + route.vias.length, 0) -
        this.routes.reduce((sum, route) => sum + route.vias.length, 0)
      this.routes = result.routes
    }
    this.activeSubSolver = undefined
    this.solved = true
  }

  getOutput(): HighDensityRoute[] {
    if (!this.solved) throw new Error("Board-edge repair has not finished")
    return this.routes
  }

  override visualize(): GraphicsObject {
    const { originalSrj, newConnections, viaHoleDiameter, connMap } =
      this.params
    const traces = convertHdRoutesToSimplifiedPcbTraces({
      hdRoutes: this.routes,
      originalConnections: originalSrj.connections,
      connections: newConnections,
      layerCount: originalSrj.layerCount,
      obstacles: originalSrj.obstacles,
      defaultViaHoleDiameter: viaHoleDiameter,
      connMap,
    })
    return convertSrjToGraphicsObject({
      ...originalSrj,
      traces: [...(originalSrj.traces ?? []), ...traces],
    })
  }
}
