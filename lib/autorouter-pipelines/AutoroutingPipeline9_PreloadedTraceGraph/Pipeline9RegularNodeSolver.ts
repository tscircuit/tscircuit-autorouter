import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { HighDensitySolver } from "../../solvers/HighDensitySolver/HighDensitySolver"
import { doesObstacleOverlapPipeline9Bounds } from "./doesObstacleOverlapPipeline9Bounds"
import { getPipeline9DirectNodeRoutes } from "./getPipeline9DirectNodeRoutes"

type Pipeline9RegularNodeSolverParams = ConstructorParameters<
  typeof HighDensitySolver
>[0] & { connMap: ConnectivityMap; tryDirectRoutes: boolean }

/**
 * Routes one node that no preloaded copper reaches. On a board with fixed
 * traces (`tryDirectRoutes`), it first tries routes that run straight between
 * each connection's ports, through one via where they change layer, checked
 * exactly against the board's pads. That finds corridors and via sites with
 * less slack than the grid search resolves, such as the one legal via centre
 * between four balls at BGA pitch. Otherwise the grid search routes the node.
 *
 * Serial, worker and remote solving all route ordinary nodes with this
 * solver, so their results match node for node.
 */
export class Pipeline9RegularNodeSolver extends HighDensitySolver {
  private hasTriedDirectRoutes = false

  constructor(
    private readonly regularParams: Pipeline9RegularNodeSolverParams,
  ) {
    super(regularParams)
  }

  override _step(): void {
    if (this.hasTriedDirectRoutes) {
      super._step()
      return
    }
    this.hasTriedDirectRoutes = true
    const directRoutes = this.getDirectRoutes()
    if (!directRoutes) {
      super._step()
      return
    }
    this.unsolvedNodePortPoints = []
    this.routes.push(...directRoutes)
    this.solved = true
  }

  private getDirectRoutes(): ReturnType<typeof getPipeline9DirectNodeRoutes> {
    const [node] = this.unsolvedNodePortPoints
    if (!this.regularParams.tryDirectRoutes) return undefined
    if (!node || this.unsolvedNodePortPoints.length !== 1) return undefined
    // A trace on the node boundary still needs its own half width.
    const reach =
      this.obstacleMargin + Math.max(this.traceWidth, this.viaDiameter) / 2
    const bounds = {
      minX: node.center.x - node.width / 2 - reach,
      maxX: node.center.x + node.width / 2 + reach,
      minY: node.center.y - node.height / 2 - reach,
      maxY: node.center.y + node.height / 2 + reach,
    }
    return getPipeline9DirectNodeRoutes({
      node,
      nearbyRoutes: [],
      nearbyObstacles: this.obstacles.filter((obstacle) =>
        doesObstacleOverlapPipeline9Bounds(obstacle, bounds),
      ),
      connMap: this.regularParams.connMap,
      traceWidth: this.traceWidth,
      viaDiameter: this.viaDiameter,
      clearance: this.obstacleMargin,
      viaToPadClearance: this.obstacleMargin,
      layerCount: this.layerCount,
      allowBlindAndBuriedVias:
        this.priorityDagOptions.allowBlindAndBuriedVias === true,
    })
  }
}
