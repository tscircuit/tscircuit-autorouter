import { segmentToBoxMinDistance } from "@tscircuit/math-utils"
import { getMutableRoutesBlockingNodePorts } from "./getMutableRoutesBlockingNodePorts"
import { getRegionalRoutingContext } from "./getRegionalRoutingContext"
import { includeRegionalPortClearance } from "./includeRegionalPortClearance"
import type { ReservedRoutingTerminal } from "lib/solvers/HyperHighDensitySolver/createIntraNodeSegmentValidator"
import { createIntraNodeRouteValidator } from "lib/solvers/HyperHighDensitySolver/createIntraNodeRouteValidator"
import { createIntraNodeSegmentValidator } from "lib/solvers/HyperHighDensitySolver/createIntraNodeSegmentValidator"
import { expandRegionalFallbackForRoutedCopper } from "./expandRegionalFallbackForRoutedCopper"
import { includePromotedRouteCenters } from "./includePromotedRouteCenters"
import { BgaEscapeRoutingSolver } from "@tscircuit/bga-escape-routing-solver"
import {
  getBgaEscapeRoutingInput,
  type BgaEscapeBoard,
} from "./getBgaEscapeRoutingInput"
import { getBgaEscapeHdRoutes } from "./getBgaEscapeHdRoutes"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import { Pipeline9HighDensityBatchSolver } from "./Pipeline9HighDensityBatchSolver"
import {
  defaultB01Params,
  HighDensitySolverB01,
  type HighDensityObstacle,
  type HighDensityRectObstacle,
  type HighDensityRouteObstacle,
  type NodeWithPortPoints as B01NodeWithPortPoints,
} from "@tscircuit/high-density-b01"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import type { CapacityMeshNodeId } from "lib/types/capacity-mesh-types"
import type { HighDensityBoardGeometry } from "lib/types/high-density-board-geometry"
import type {
  HighDensityIntraNodeRoute,
  HighDensityRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { Obstacle, SimpleRouteJson } from "lib/types/srj-types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import { BaseSolver } from "../../solvers/BaseSolver"
import { HighDensitySolver } from "../../solvers/HighDensitySolver/HighDensitySolver"
import type { PreloadedHighDensityRoute } from "./convertPreloadedTraceToHdRoutes"
import {
  arePipeline9RoutesOnSameNet,
  doPipeline9RoutesHaveCopperConflict,
  getPipeline9RouteCopperGeometry,
} from "./pipeline9FixedRouteCopper"
import {
  createRegionalFallbackProblem,
  type FixedRouteSection,
  spliceFixedRouteSectionWithMutationMask,
} from "./pipeline9RegionalFallback"
import { Pipeline9RegionalFallbackSolver } from "./Pipeline9RegionalFallbackSolver"
import {
  addTerminalPcbPortIds,
  preparePreloadedTerminalRoutes,
} from "./pipeline9TerminalRoutes"

type BgaEscapeAttempt = {
  board: BgaEscapeBoard
  solver: BgaEscapeRoutingSolver
}

export type Pipeline9HighDensitySolverParams = {
  reservedTerminals?: readonly ReservedRoutingTerminal[]
  nodePortPoints: NodeWithPortPoints[]
  bgaEscapeBoard?: BgaEscapeBoard
  fixedHdRoutes: PreloadedHighDensityRoute[]
  connMap: ConnectivityMap
  colorMap?: Record<string, string>
  obstacles: Obstacle[]
  boardGeometry?: HighDensityBoardGeometry
  layerCount: number
  allowViaInPad?: boolean
  allowBlindAndBuriedVias?: boolean
  viaDiameter: number
  viaHoleDiameter?: number
  minViaHoleEdgeToViaHoleEdgeClearance?: number
  traceWidth: number
  obstacleMargin: number
  minClearance?: number
  viaCopperClearance?: number
  viaToPadClearance?: number
  effort: number
  nodePfById?:
    | Map<CapacityMeshNodeId, number | null>
    | Record<string, number | null>
  preserveTerminalPcbPortIds?: boolean
  includeBoardObstacles?: boolean
  enableRegionalFallback?: boolean
  maxB01Rips?: number
  b01RepairOptions?: Pick<
    ConstructorParameters<typeof HighDensitySolverB01>[0],
    "lowResolutionCellSize" | "obstacleClearanceMargin"
  >
  captureSearchDebug?: boolean
}

type NodeBounds = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

const getNodeBounds = (
  node: NodeWithPortPoints,
  margin: number,
): NodeBounds => ({
  minX: node.center.x - node.width / 2 - margin,
  maxX: node.center.x + node.width / 2 + margin,
  minY: node.center.y - node.height / 2 - margin,
  maxY: node.center.y + node.height / 2 + margin,
})

const pointRadiusOverlapsNode = (
  point: { x: number; y: number },
  radius: number,
  nodeBounds: NodeBounds,
): boolean => {
  const dx = Math.max(nodeBounds.minX - point.x, 0, point.x - nodeBounds.maxX)
  const dy = Math.max(nodeBounds.minY - point.y, 0, point.y - nodeBounds.maxY)
  return dx * dx + dy * dy <= radius * radius
}

const segmentBoundsOverlapNode = (
  start: { x: number; y: number },
  end: { x: number; y: number },
  radius: number,
  nodeBounds: NodeBounds,
): boolean =>
  Math.min(start.x, end.x) - radius <= nodeBounds.maxX &&
  Math.max(start.x, end.x) + radius >= nodeBounds.minX &&
  Math.min(start.y, end.y) - radius <= nodeBounds.maxY &&
  Math.max(start.y, end.y) + radius >= nodeBounds.minY

const routeOverlapsNode = (
  route: HighDensityRoute,
  node: NodeWithPortPoints,
  nodeBounds: NodeBounds,
  routedCopperRadius: number,
  board: Pick<SimpleRouteJson, "layerCount" | "allowBlindAndBuriedVias">,
): boolean => {
  const availableZ = new Set(
    node.availableZ ?? node.portPoints.map((portPoint) => portPoint.z),
  )
  const geometry = getPipeline9RouteCopperGeometry(route, board)
  return (
    geometry.wireSegments.some(
      (segment) =>
        availableZ.has(segment.z) &&
        segmentBoundsOverlapNode(
          segment.start,
          segment.end,
          segment.width / 2 + routedCopperRadius,
          nodeBounds,
        ),
    ) ||
    geometry.viaSpans.some(
      (via) =>
        [...availableZ].some((z) => z >= via.minZ && z <= via.maxZ) &&
        pointRadiusOverlapsNode(
          via.center,
          via.diameter / 2 + routedCopperRadius,
          nodeBounds,
        ),
    )
  )
}

const convertFixedRouteToB01Obstacles = (
  route: PreloadedHighDensityRoute,
  node: NodeWithPortPoints,
  board: Pick<SimpleRouteJson, "layerCount" | "allowBlindAndBuriedVias">,
): HighDensityRouteObstacle[] => {
  const availableZ = new Set(
    node.availableZ ?? node.portPoints.map((portPoint) => portPoint.z),
  )
  if (availableZ.size === 0) {
    throw new Error(
      `Pipeline9 B01 node "${node.capacityMeshNodeId}" has no available layers`,
    )
  }

  const baseObstacle = {
    type: "route" as const,
    connectionName: route.connectionName,
    rootConnectionName: route.rootConnectionName,
    traceThickness: route.traceThickness,
    viaDiameter: route.viaDiameter,
  }
  const obstacles: HighDensityRouteObstacle[] = []
  const geometry = getPipeline9RouteCopperGeometry(route, board)
  for (const segment of geometry.wireSegments) {
    if (!availableZ.has(segment.z)) continue
    obstacles.push({
      ...baseObstacle,
      traceThickness: segment.width,
      route: [segment.start, segment.end],
      vias: [],
    })
  }
  for (const via of geometry.viaSpans) {
    if (![...availableZ].some((z) => z >= via.minZ && z <= via.maxZ)) continue
    obstacles.push({
      ...baseObstacle,
      viaDiameter: via.diameter,
      route: [
        { ...via.center, z: via.minZ },
        { ...via.center, z: via.maxZ },
      ],
      vias: [
        {
          ...via.center,
          zStart: via.minZ,
          zEnd: via.maxZ,
        },
      ],
    })
  }
  return obstacles
}

const obstacleOverlapsNode = (
  obstacle: Obstacle,
  nodeBounds: NodeBounds,
): boolean => {
  const rotationRadians = ((obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rotationRadians))
  const sin = Math.abs(Math.sin(rotationRadians))
  const rotatedHalfWidth =
    (obstacle.width / 2) * cos + (obstacle.height / 2) * sin
  const rotatedHalfHeight =
    (obstacle.width / 2) * sin + (obstacle.height / 2) * cos
  return (
    obstacle.center.x - rotatedHalfWidth <= nodeBounds.maxX &&
    obstacle.center.x + rotatedHalfWidth >= nodeBounds.minX &&
    obstacle.center.y - rotatedHalfHeight <= nodeBounds.maxY &&
    obstacle.center.y + rotatedHalfHeight >= nodeBounds.minY
  )
}

const convertObstacleToB01Obstacle = ({
  obstacle,
  node,
  connMap,
  layerCount,
}: {
  obstacle: Obstacle
  node: NodeWithPortPoints
  connMap: ConnectivityMap
  layerCount: number
}): HighDensityRectObstacle | undefined => {
  const availableZ = new Set(
    node.availableZ ?? node.portPoints.map((portPoint) => portPoint.z),
  )
  const zLayers = (
    obstacle.zLayers ??
    obstacle.layers.map((layer) => mapLayerNameToZ(layer, layerCount))
  ).filter((z) => availableZ.has(z))
  if (zLayers.length === 0) return undefined
  const connectionName =
    obstacle.connectedTo[0] ??
    obstacle.obstacleId ??
    `pipeline9_obstacle_${obstacle.center.x}_${obstacle.center.y}`
  return {
    type: "rect",
    connectionName,
    rootConnectionName:
      connMap.getNetConnectedToId(connectionName) ?? connectionName,
    center: obstacle.center,
    width: obstacle.width,
    height: obstacle.height,
    ccwRotationDegrees: obstacle.ccwRotationDegrees,
    zLayers,
  }
}

const normalizePortPoint = (
  portPoint: PortPoint,
  connMap: ConnectivityMap,
): PortPoint => ({
  ...portPoint,
  rootConnectionName:
    connMap.getNetConnectedToId(
      portPoint.rootConnectionName ?? portPoint.connectionName,
    ) ??
    portPoint.rootConnectionName ??
    portPoint.connectionName,
})

export const normalizePipeline9NodeRootConnectionNames = (
  node: NodeWithPortPoints,
  connMap: ConnectivityMap,
): NodeWithPortPoints => {
  return {
    ...node,
    portPoints: node.portPoints.map((portPoint) =>
      normalizePortPoint(portPoint, connMap),
    ),
    portPointsInPairs: node.portPointsInPairs?.map(([start, end]) => [
      normalizePortPoint(start, connMap),
      normalizePortPoint(end, connMap),
    ]),
  }
}

const restoreRootConnectionNames = (
  routes: HighDensityIntraNodeRoute[],
  node: NodeWithPortPoints,
): HighDensityIntraNodeRoute[] =>
  routes.map((route) => ({
    ...route,
    rootConnectionName:
      node.portPoints.find(
        (portPoint) => portPoint.connectionName === route.connectionName,
      )?.rootConnectionName ?? route.rootConnectionName,
  }))

export type Pipeline9RegularNodeSolverParams = {
  reservedTerminals?: readonly ReservedRoutingTerminal[]
  fixedHdRoutes?: HighDensityRoute[]
  nodeWithPortPoints: NodeWithPortPoints
  connMap: ConnectivityMap
  colorMap: Record<string, string>
  viaDiameter: number
  viaHoleDiameter?: number
  minViaHoleEdgeToViaHoleEdgeClearance?: number
  traceWidth: number
  obstacleMargin: number
  effort: number
  nodePfById:
    | Map<CapacityMeshNodeId, number | null>
    | Record<string, number | null>
  obstacles: Obstacle[]
  boardGeometry?: HighDensityBoardGeometry
  allowViaInPad?: boolean
  allowBlindAndBuriedVias?: boolean
  priorityDagSearch?: boolean
  priorityDiagnostics?: Record<string, number>
  captureSearchDebug?: boolean
  layerCount: number
  preservePhysicalGeometry?: boolean
  growShrinkSolutionValidator?: (routes: HighDensityRoute[]) => boolean
}

/**
 * Creates the regular high-density configuration. The priority policy is
 * explicit and requires the caller's full drill context. Projected
 * network requests leave it disabled; owned local routing supplies that context.
 */
export const createPipeline9RegularNodeSolver = ({
  reservedTerminals,
  fixedHdRoutes,
  nodeWithPortPoints,
  connMap,
  colorMap,
  viaDiameter,
  viaHoleDiameter,
  minViaHoleEdgeToViaHoleEdgeClearance,
  allowBlindAndBuriedVias,
  allowViaInPad,
  preservePhysicalGeometry,
  growShrinkSolutionValidator,
  priorityDiagnostics,
  priorityDagSearch = false,
  captureSearchDebug = false,
  traceWidth,
  obstacleMargin,
  effort,
  nodePfById,
  obstacles,
  boardGeometry,
  layerCount,
}: Pipeline9RegularNodeSolverParams): HighDensitySolver =>
  new HighDensitySolver({
    reservedTerminals,
    fixedHdRoutes,
    nodePortPoints: [
      normalizePipeline9NodeRootConnectionNames(nodeWithPortPoints, connMap),
    ],
    colorMap,
    connMap,
    viaDiameter,
    traceWidth,
    obstacleMargin,
    effort,
    nodePfById,
    obstacles,
    layerCount,
    useGrowShrinkHighDensityIntraNodeSolver: true,
    preservePhysicalGeometry,
    growShrinkSolutionValidator,
    enableNegotiatedSearch: true,
    gridSearchSegmentWork: 500,
    gridSearchWorkScale: layerCount > 2 ? 0.25 : 1,
    rejectOverlappingTerminals: layerCount > 2,
    boardGeometry,
    preserveTerminalPcbPortIds: false,
    growShrinkFallbackToInvalidGeometryOnFailure: false,
    captureSearchDebug,
    priorityDagSearch,
    priorityDiagnostics,
    viaHoleDiameter,
    minViaHoleEdgeToViaHoleEdgeClearance,
    allowBlindAndBuriedVias,
    allowViaInPad,
  })

/**
 * Uses Pipeline7's detailed solver for ordinary nodes and B01 where local
 * preloaded copper must remain a layer-aware obstacle. If B01 cannot finish,
 * the regional adapter reroutes and splices only the intersecting preload.
 */
export class Pipeline9HighDensitySolver extends BaseSolver {
  readonly fixedHdRoutes: PreloadedHighDensityRoute[]
  readonly connMap: ConnectivityMap
  readonly colorMap: Record<string, string>
  readonly obstacles: Obstacle[]
  readonly boardGeometry?: HighDensityBoardGeometry
  readonly layerCount: number
  readonly allowBlindAndBuriedVias: boolean
  readonly viaDiameter: number
  readonly traceWidth: number
  readonly obstacleMargin: number
  readonly viaToPadClearance?: number
  readonly effort: number
  readonly nodePfById: Map<CapacityMeshNodeId, number | null>
  readonly preserveTerminalPcbPortIds: boolean
  readonly includeBoardObstacles: boolean
  readonly enableRegionalFallback: boolean
  readonly maxB01Rips?: number
  private reservedTerminals: readonly ReservedRoutingTerminal[]
  private readonly plannedNodes = new Map<
    CapacityMeshNodeId,
    NodeWithPortPoints
  >()
  private readonly completedRouteNodeIds = new Map<
    HighDensityRoute,
    CapacityMeshNodeId
  >()
  private activeRegionalContext?: ReturnType<typeof getRegionalRoutingContext>
  readonly routes: HighDensityIntraNodeRoute[] = []
  readonly failedSolvers: HighDensitySolverB01[] = []
  readonly unsolvedNodePortPoints: NodeWithPortPoints[]
  readonly fixedRouteReplacements = new Map<string, PreloadedHighDensityRoute>()
  readonly removedFixedRouteConnectionNames = new Set<string>()
  readonly preloadedTraceMutationMasks = new Map<string, boolean[]>()

  activeRegularSolver: HighDensitySolver | null = null
  activeB01Solver: HighDensitySolverB01 | null = null
  activeFallbackSolver: Pipeline9RegionalFallbackSolver | null = null
  activeFallbackFixedRouteSections = new Map<string, FixedRouteSection>()
  activeFallbackFixedObstacleRoutes: PreloadedHighDensityRoute[] = []
  activeFallbackPromotedFixedRouteConnectionNames = new Set<string>()
  activeFallbackReason: string | null = null
  activeNode: NodeWithPortPoints | null = null

  private bgaEscapeAttempt?: BgaEscapeAttempt
  private asyncRunning = false

  constructor(private readonly params: Pipeline9HighDensitySolverParams) {
    super()
    this.connMap = params.connMap
    this.fixedHdRoutes = preparePreloadedTerminalRoutes(params)
    this.colorMap = params.colorMap ?? {}
    this.obstacles = params.obstacles
    this.reservedTerminals =
      params.reservedTerminals ??
      params.nodePortPoints.flatMap((node) =>
        node.portPoints.map((point) => ({
          ...point,
          traceThickness: params.traceWidth,
        })),
      )
    this.boardGeometry = params.boardGeometry
    this.layerCount = params.layerCount
    this.allowBlindAndBuriedVias = params.allowBlindAndBuriedVias ?? false
    this.viaDiameter = params.viaDiameter
    this.traceWidth = params.traceWidth
    this.obstacleMargin = params.obstacleMargin
    this.viaToPadClearance = params.viaToPadClearance
    this.effort = params.effort
    this.nodePfById =
      params.nodePfById instanceof Map
        ? new Map(params.nodePfById)
        : new Map(Object.entries(params.nodePfById ?? {}))
    this.preserveTerminalPcbPortIds = params.preserveTerminalPcbPortIds ?? false
    this.includeBoardObstacles = params.includeBoardObstacles ?? false
    this.enableRegionalFallback = params.enableRegionalFallback ?? true
    this.maxB01Rips = params.maxB01Rips
    this.unsolvedNodePortPoints = [...params.nodePortPoints]
    for (const node of params.nodePortPoints)
      this.plannedNodes.set(node.capacityMeshNodeId, node)
    this.MAX_ITERATIONS = 100e6 * this.effort
    this.stats = {
      nodeCount: params.nodePortPoints.length,
      solvedNodeCount: 0,
      fixedObstacleCount: params.fixedHdRoutes.length,
      fixedObstacleUses: 0,
      boardObstacleUses: 0,
      fallbackNodeCount: 0,
      regularNodeCount: 0,
      b01NodeCount: 0,
      reroutedFixedRouteCount: 0,
      reroutedFixedRouteSectionCount: 0,
      promotedFallbackAttemptCount: 0,
      promotedFixedRouteCount: 0,
      regionalPreloadedViaCandidateRejectionCount: 0,
      regionalForceImproveCandidateRejectionCount: 0,
      regionalRepairCandidateRejectionCount: 0,
    }
  }

  readonly benchmarkDiagnosticCounters: Record<string, number> = {}

  override getSolverName(): string {
    return "Pipeline9HighDensitySolver"
  }

  /** Independent batches use the host runtime; preloaded repairs retain serial visibility. */
  async solveAsync(
    runtime?: SolverRuntimeExecutor,
    stopAtIteration = Infinity,
  ): Promise<void> {
    if (this.asyncRunning)
      throw new Error("High-density solveAsync is already running")
    if (this.solved || this.failed || this.iterations >= stopAtIteration) return
    const startTime = performance.now()
    try {
      if (runtime === undefined) {
        if (stopAtIteration === Infinity) this.solve()
        else this.solveUntilIteration(stopAtIteration)
        return
      }
      if (this.fixedHdRoutes.length > 0) {
        this.solveUntilIteration(stopAtIteration)
        return
      }
      while (
        this.activeNode &&
        !this.solved &&
        !this.failed &&
        this.iterations < stopAtIteration
      )
        this.step()
      if (this.solved || this.failed || this.iterations >= stopAtIteration)
        return
      this.asyncRunning = true
      const nodes = [...this.unsolvedNodePortPoints].reverse()
      const {
        connMap,
        nodePortPoints: _,
        bgaEscapeBoard: _bgaEscapeBoard,
        ...params
      } = this.params
      // Keep the expensive board context to a bounded number of messages.
      // Assign crowded nodes first so a difficult node does not start only
      // after hundreds of inexpensive nodes have passed through the pool.
      const batches = Array.from(
        { length: Math.min(16, nodes.length) },
        () => ({
          work: 0,
          nodes: [] as { node: NodeWithPortPoints; index: number }[],
        }),
      )
      const plannedNodes = nodes
        .map((node, index) => ({ node, index }))
        .sort((a, b) => b.node.portPoints.length - a.node.portPoints.length)
      for (const entry of plannedNodes) {
        const batch = batches.reduce((best, candidate) =>
          candidate.work < best.work ? candidate : best,
        )
        batch.nodes.push(entry)
        batch.work += Math.max(1, entry.node.portPoints.length) ** 3
      }
      const pending = []
      for (const batch of batches) {
        const nodePfById = new Map(
          batch.nodes.map(({ node }) => [
            node.capacityMeshNodeId,
            this.nodePfById.get(node.capacityMeshNodeId) ?? null,
          ]),
        )
        const promise = runtime
          .executeAsync(Pipeline9HighDensityBatchSolver, {
            ...params,
            reservedTerminals: this.reservedTerminals,
            nodePortPoints: batch.nodes.map(({ node }) => node),
            nodePfById,
            connectivityNetMap: connMap.netMap,
            maxIterations: this.MAX_ITERATIONS,
          })
          .then(
            (results) => {
              // Each batch promise owns execution telemetry exactly once,
              // including completed nodes outside the accepted serial prefix.
              for (const result of results) {
                for (const [key, value] of Object.entries(
                  result.benchmarkDiagnosticCounters,
                )) {
                  this.benchmarkDiagnosticCounters[key] =
                    (this.benchmarkDiagnosticCounters[key] ?? 0) + value
                }
              }
              this.benchmarkDiagnosticCounters.priorityWorkerBatchesCompleted =
                (this.benchmarkDiagnosticCounters
                  .priorityWorkerBatchesCompleted ?? 0) + 1
              this.benchmarkDiagnosticCounters.priorityWorkerNodesCompleted =
                (this.benchmarkDiagnosticCounters
                  .priorityWorkerNodesCompleted ?? 0) + results.length
              return { type: "result" as const, results }
            },
            (error: unknown) => ({ type: "error" as const, error }),
          )
        for (const [batchIndex, { index }] of batch.nodes.entries()) {
          pending[index] = promise.then((outcome) =>
            outcome.type === "error"
              ? outcome
              : {
                  type: "result" as const,
                  result: outcome.results[batchIndex]!,
                },
          )
        }
      }
      this.benchmarkDiagnosticCounters.priorityWorkerBatchesDispatched =
        (this.benchmarkDiagnosticCounters.priorityWorkerBatchesDispatched ??
          0) + batches.length
      this.benchmarkDiagnosticCounters.priorityWorkerNodesDispatched =
        (this.benchmarkDiagnosticCounters.priorityWorkerNodesDispatched ?? 0) +
        nodes.length
      for (const promise of pending) {
        const outcome = await promise
        if (outcome.type === "error") throw outcome.error
        const result = outcome.result
        const logicalIterations = result.iterations - (result.solved ? 1 : 0)
        if (
          this.iterations + logicalIterations >
          Math.min(this.MAX_ITERATIONS, stopAtIteration)
        ) {
          // Replay only the remaining serial prefix when a batch crosses a budget.
          this.asyncRunning = false
          this.solveUntilIteration(stopAtIteration)
          return
        }
        this.benchmarkDiagnosticCounters.priorityWorkerNodesAccepted =
          (this.benchmarkDiagnosticCounters.priorityWorkerNodesAccepted ?? 0) +
          1
        this.iterations += logicalIterations
        this.routes.push(...result.routes)
        for (const [key, value] of Object.entries(result.stats)) {
          if (key !== "nodeCount" && key !== "fixedObstacleCount")
            this.stats[key] += value
        }
        this.unsolvedNodePortPoints.splice(
          -result.consumedNodeCount,
          result.consumedNodeCount,
        )
        this.progress = this.computeProgress()
        if (!result.solved) {
          this.error = result.error
          this.failed = true
          return
        }
      }
      this.asyncRunning = false
      if (this.iterations < stopAtIteration) this.step()
    } catch (error) {
      this.failed = true
      this.error = `Pipeline9 high-density runtime error: ${error}`
      throw error
    } finally {
      this.asyncRunning = false
      this.timeToSolve = performance.now() - startTime
    }
  }

  private solveUntilIteration(stopAtIteration: number): void {
    while (!this.solved && !this.failed && this.iterations < stopAtIteration) {
      this.step()
    }
  }

  get completedBoardRoutes(): HighDensityIntraNodeRoute[] | undefined {
    if (this.solved && this.bgaEscapeAttempt?.solver.solved) return this.routes
  }

  getUpdatedFixedHdRoutes(): PreloadedHighDensityRoute[] {
    return this.fixedHdRoutes.flatMap((route) => {
      if (this.removedFixedRouteConnectionNames.has(route.connectionName)) {
        return []
      }
      return [this.fixedRouteReplacements.get(route.connectionName) ?? route]
    })
  }

  /** Board-world nodes after accepted regional path replacements. */
  getUpdatedNodePortPoints(): NodeWithPortPoints[] {
    return structuredClone([...this.plannedNodes.values()])
  }

  protected finishActiveNode(routes: HighDensityIntraNodeRoute[]): void {
    const solvedRoutes = this.activeNode
      ? restoreRootConnectionNames(routes, this.activeNode)
      : routes
    const finishedRoutes =
      this.preserveTerminalPcbPortIds && this.activeNode
        ? addTerminalPcbPortIds({
            routes: solvedRoutes,
            portPoints: this.activeNode.portPoints,
            connMap: this.connMap,
          })
        : solvedRoutes
    this.routes.push(...finishedRoutes)
    for (const route of finishedRoutes)
      this.completedRouteNodeIds.set(route, this.activeNode!.capacityMeshNodeId)
    this.stats.solvedNodeCount = Number(this.stats.solvedNodeCount ?? 0) + 1
    this.activeB01Solver = null
    this.activeRegularSolver = null
    this.activeFallbackSolver = null
    this.activeFallbackFixedRouteSections.clear()
    this.activeFallbackFixedObstacleRoutes = []
    this.activeFallbackPromotedFixedRouteConnectionNames.clear()
    this.activeFallbackReason = null
    this.activeRegionalContext = undefined
    this.activeNode = null
  }

  protected startRegularSolver(node: NodeWithPortPoints): void {
    this.activeNode = node
    const fixedHdRoutes =
      this.includeBoardObstacles &&
      this.fixedHdRoutes.some((route) => route.isFixed === true)
        ? [...this.getUpdatedFixedHdRoutes(), ...this.routes]
        : undefined
    const validateRoutes = fixedHdRoutes
      ? createIntraNodeRouteValidator({
          fixedHdRoutes: fixedHdRoutes!,
          obstacles: this.obstacles,
          reservedTerminals: this.reservedTerminals,
          connMap: this.connMap,
          layerCount: this.layerCount,
          clearance: this.obstacleMargin,
          allowViaInPad: this.params.allowViaInPad,
          allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
        })
      : undefined
    this.activeRegularSolver = createPipeline9RegularNodeSolver({
      fixedHdRoutes,
      reservedTerminals: fixedHdRoutes ? this.reservedTerminals : undefined,
      nodeWithPortPoints: node,
      preservePhysicalGeometry: fixedHdRoutes ? true : undefined,
      growShrinkSolutionValidator: validateRoutes,
      allowViaInPad: this.params.allowViaInPad,
      colorMap: this.colorMap,
      connMap: this.connMap,
      viaDiameter: this.viaDiameter,
      traceWidth: this.traceWidth,
      obstacleMargin: this.obstacleMargin,
      effort: this.effort,
      nodePfById: this.nodePfById,
      obstacles: this.obstacles,
      boardGeometry: this.boardGeometry,
      layerCount: this.layerCount,
      viaHoleDiameter: this.params.viaHoleDiameter,
      minViaHoleEdgeToViaHoleEdgeClearance:
        this.params.minViaHoleEdgeToViaHoleEdgeClearance,
      allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
      priorityDiagnostics: this.benchmarkDiagnosticCounters,
      priorityDagSearch: true,
      captureSearchDebug: this.params.captureSearchDebug,
    })
    this.stats.regularNodeCount = Number(this.stats.regularNodeCount ?? 0) + 1
  }

  private startRegionalFallback(
    promotedFixedRouteConnectionNames: ReadonlySet<string> = new Set(),
  ): void {
    if (!this.activeNode) {
      throw new Error(
        "Pipeline9 cannot start a regional fallback without an active node",
      )
    }

    const isPromotedAttempt = promotedFixedRouteConnectionNames.size > 0
    const normalizedNode = normalizePipeline9NodeRootConnectionNames(
      this.activeNode,
      this.connMap,
    )
    let regionalNode: NodeWithPortPoints = {
      ...normalizedNode,
      // The capacity path fixes each ordinary node to its assigned layers.
      // Once B01 has proved that assignment unroutable, the regional repair
      // must be able to add a legal layer transition; board obstacles still
      // constrain which of these layers it can actually use.
      availableZ: Array.from({ length: this.layerCount }, (_, z) => z),
    }
    const fixedHdRoutes = this.getUpdatedFixedHdRoutes()
    const hasImmutablePreload = this.fixedHdRoutes.some(
      (route) => route.isFixed === true,
    )
    if (hasImmutablePreload) {
      promotedFixedRouteConnectionNames = new Set([
        ...promotedFixedRouteConnectionNames,
        ...[
          ...getMutableRoutesBlockingNodePorts({
            node: normalizedNode,
            routes: fixedHdRoutes,
            connMap: this.connMap,
            traceWidth: this.traceWidth,
            clearance: this.obstacleMargin,
            layerCount: this.layerCount,
            allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
          }),
        ].map((route) => route.connectionName),
      ])
      regionalNode = includePromotedRouteCenters(
        regionalNode,
        fixedHdRoutes,
        promotedFixedRouteConnectionNames,
        this.obstacleMargin + Math.max(this.traceWidth, this.viaDiameter) / 2,
      )
    }
    let fallbackProblem = createRegionalFallbackProblem(
      regionalNode,
      fixedHdRoutes,
      promotedFixedRouteConnectionNames,
    )
    const hasOverlappingCut =
      hasImmutablePreload &&
      fallbackProblem.nodeWithPortPoints.portPoints
        .slice(normalizedNode.portPoints.length)
        .some((cut) =>
          normalizedNode.portPoints.some(
            (port) =>
              cut.z === port.z &&
              !arePipeline9RoutesOnSameNet(
                { left: cut, right: port },
                this.connMap,
              ) &&
              Math.hypot(cut.x - port.x, cut.y - port.y) <
                this.traceWidth + this.obstacleMargin - 1e-6,
          ),
        )
    // Conflict checks include the copper clearance envelope. A promoted
    // centerline that only touches the node needs that same envelope to
    // produce a movable section instead of an isolated zero-length slice.
    if (
      hasOverlappingCut ||
      (hasImmutablePreload &&
        [...fallbackProblem.fixedRouteSectionsByConnectionName.values()].some(
          (section) =>
            section.sourceRoutes.some(
              (route) => route.traceThickness > this.traceWidth,
            ),
        )) ||
      [...promotedFixedRouteConnectionNames].some(
        (connectionName) =>
          ![
            ...fallbackProblem.fixedRouteSectionsByConnectionName.values(),
          ].some((section) =>
            section.sourceRoutes.some(
              (route) => route.connectionName === connectionName,
            ),
          ),
      )
    ) {
      const regionalMargin =
        this.obstacleMargin + Math.max(this.traceWidth, this.viaDiameter) / 2
      regionalNode.width += regionalMargin * 2
      regionalNode.height += regionalMargin * 2
      fallbackProblem = createRegionalFallbackProblem(
        regionalNode,
        fixedHdRoutes,
        promotedFixedRouteConnectionNames,
      )
    }
    if (hasImmutablePreload) {
      const expanded = expandRegionalFallbackForRoutedCopper({
        node: regionalNode,
        problem: fallbackProblem,
        fixedRoutes: fixedHdRoutes,
        completedRoutes: this.routes,
        reservedTerminals: this.reservedTerminals,
        connMap: this.connMap,
        traceWidth: this.traceWidth,
        obstacleMargin: this.obstacleMargin,
        layerCount: this.layerCount,
        allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
        promotedFixedRouteConnectionNames,
      })
      regionalNode = expanded.node
      fallbackProblem = expanded.problem
    }
    this.activeRegionalContext = undefined
    if (this.includeBoardObstacles && hasImmutablePreload) {
      const requiredNodeIds = new Set<CapacityMeshNodeId>()
      const hasLayerTransition = normalizedNode.portPoints.some((point) =>
        normalizedNode.portPoints.some(
          (other) =>
            point.connectionName === other.connectionName &&
            point.z !== other.z,
        ),
      )
      if (
        hasLayerTransition &&
        Math.min(normalizedNode.width, normalizedNode.height) < this.viaDiameter
      ) {
        // A mesh boundary is not a physical via keepout. If the assigned
        // transition cannot contain its barrel, retain the outer anchors of
        // its directly connected cells instead of fixing coincident handoffs.
        // Only one hop is selected; following entire nets grows board-wide.
        const portIds = new Set(
          normalizedNode.portPoints.flatMap((point) =>
            point.portPointId ? [point.portPointId] : [],
          ),
        )
        for (const planned of this.plannedNodes.values()) {
          if (
            planned.capacityMeshNodeId !== normalizedNode.capacityMeshNodeId &&
            planned.portPoints.some(
              (point) => point.portPointId && portIds.has(point.portPointId),
            )
          ) {
            requiredNodeIds.add(planned.capacityMeshNodeId)
          }
        }
      }
      for (const route of this.routes) {
        if (
          normalizedNode.portPoints.every((point) =>
            arePipeline9RoutesOnSameNet(
              { left: point, right: route },
              this.connMap,
            ),
          )
        )
          continue
        const geometry = getPipeline9RouteCopperGeometry(route, this)
        const intersects =
          geometry.wireSegments.some(
            (wire) =>
              segmentToBoxMinDistance(wire.start, wire.end, regionalNode) <
              wire.width / 2 + this.obstacleMargin,
          ) ||
          geometry.viaSpans.some(
            (via) =>
              segmentToBoxMinDistance(via.center, via.center, regionalNode) <
              via.diameter / 2 + this.obstacleMargin,
          )
        if (intersects)
          requiredNodeIds.add(this.completedRouteNodeIds.get(route)!)
      }
      while (
        fallbackProblem.fixedRouteSectionsByConnectionName.size > 0 ||
        requiredNodeIds.size > 0
      ) {
        const context = getRegionalRoutingContext({
          node: normalizedNode,
          routingNode: fallbackProblem.nodeWithPortPoints,
          plannedNodes: [...this.plannedNodes.values()].map((planned) =>
            normalizePipeline9NodeRootConnectionNames(planned, this.connMap),
          ),
          reservedTerminals: this.reservedTerminals.map((point) => ({
            ...point,
            ...normalizePortPoint(point, this.connMap),
          })),
          requiredNodeIds,
        })
        this.activeRegionalContext =
          context.nodes.length > 1 ? context : undefined
        const selectedIds = new Set(
          context.nodes.map((node) => node.capacityMeshNodeId),
        )
        const blockers = getMutableRoutesBlockingNodePorts({
          node: context.plannedNode,
          routes: this.routes.filter(
            (route) => !selectedIds.has(this.completedRouteNodeIds.get(route)!),
          ),
          connMap: this.connMap,
          traceWidth: this.traceWidth,
          clearance: this.obstacleMargin,
          layerCount: this.layerCount,
          allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
        })
        if (blockers.size === 0) break
        for (const route of blockers)
          requiredNodeIds.add(this.completedRouteNodeIds.get(route)!)
      }
    }
    const regionalNodeIds = new Set(
      this.activeRegionalContext?.nodes.map((node) => node.capacityMeshNodeId),
    )
    const completedRoutes = this.routes.filter(
      (route) => !regionalNodeIds.has(this.completedRouteNodeIds.get(route)!),
    )
    if (this.activeRegionalContext) {
      const context = this.activeRegionalContext
      const blockingNames = new Set(
        [
          ...getMutableRoutesBlockingNodePorts({
            node: context.plannedNode,
            routes: fixedHdRoutes,
            connMap: this.connMap,
            traceWidth: this.traceWidth,
            clearance: this.obstacleMargin,
            layerCount: this.layerCount,
            allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
          }),
        ].map((route) => route.connectionName),
      )
      const involvedNames = new Set(blockingNames)
      for (const section of fallbackProblem.fixedRouteSectionsByConnectionName.values()) {
        for (const route of section.sourceRoutes)
          involvedNames.add(route.connectionName)
      }
      const affectedRoutes = fixedHdRoutes.filter((route) =>
        involvedNames.has(route.connectionName),
      )
      const repairNode = includeRegionalPortClearance({
        node: {
          ...context.plannedNode,
          center: context.routingNode.center,
          width: context.routingNode.width,
          height: context.routingNode.height,
        },
        routes: affectedRoutes,
        traceWidth: this.traceWidth,
        clearance: this.obstacleMargin,
        layerCount: this.layerCount,
        allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
      })
      const recutProblem = createRegionalFallbackProblem(
        repairNode,
        fixedHdRoutes,
        involvedNames,
      )
      const recut = expandRegionalFallbackForRoutedCopper({
        node: repairNode,
        problem: recutProblem,
        fixedRoutes: fixedHdRoutes,
        completedRoutes,
        reservedTerminals: context.reservedTerminals,
        connMap: this.connMap,
        traceWidth: this.traceWidth,
        obstacleMargin: this.obstacleMargin,
        layerCount: this.layerCount,
        allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
        promotedFixedRouteConnectionNames: involvedNames,
      }).problem
      fallbackProblem = recut
      context.routingNode = recut.nodeWithPortPoints
      context.plannedNode = {
        ...context.plannedNode,
        center: context.routingNode.center,
        width: context.routingNode.width,
        height: context.routingNode.height,
      }
      promotedFixedRouteConnectionNames = new Set([
        ...promotedFixedRouteConnectionNames,
        ...blockingNames,
      ])
    }
    const movableFixedRouteConnectionNames = new Set(
      [...fallbackProblem.fixedRouteSectionsByConnectionName.values()].flatMap(
        (section) => section.sourceRoutes.map((route) => route.connectionName),
      ),
    )
    for (const connectionName of promotedFixedRouteConnectionNames) {
      if (!movableFixedRouteConnectionNames.has(connectionName)) {
        throw new Error(
          `Pipeline9 could not promote fixed route "${connectionName}" into the active regional fallback`,
        )
      }
    }
    const newlyPromotedFixedRouteCount = [
      ...promotedFixedRouteConnectionNames,
    ].filter(
      (connectionName) =>
        !this.activeFallbackPromotedFixedRouteConnectionNames.has(
          connectionName,
        ),
    ).length
    this.activeFallbackFixedRouteSections =
      fallbackProblem.fixedRouteSectionsByConnectionName
    this.activeFallbackFixedObstacleRoutes = fallbackProblem.fixedObstacleRoutes
    this.activeFallbackPromotedFixedRouteConnectionNames = new Set(
      promotedFixedRouteConnectionNames,
    )
    let regionalCopperRoutes: HighDensityRoute[] =
      this.activeFallbackFixedObstacleRoutes
    if (hasImmutablePreload) {
      // Growth can leave the initial cell. Every completed route stays fixed
      // throughout the expanded physical search.
      regionalCopperRoutes = [...regionalCopperRoutes, ...completedRoutes]
    }
    this.activeFallbackSolver = new Pipeline9RegionalFallbackSolver({
      captureSearchDebug: this.params.captureSearchDebug,
      nodeWithPortPoints:
        this.activeRegionalContext?.routingNode ??
        fallbackProblem.nodeWithPortPoints,
      reservedTerminals: hasImmutablePreload
        ? (this.activeRegionalContext?.reservedTerminals ??
          this.reservedTerminals)
        : undefined,
      colorMap: this.colorMap,
      connMap: this.connMap,
      viaDiameter: this.viaDiameter,
      traceWidth: this.traceWidth,
      obstacleMargin: this.obstacleMargin,
      minClearance: this.params.minClearance,
      viaCopperClearance: this.params.viaCopperClearance,
      effort: this.effort,
      nodePfById: this.nodePfById,
      obstacles: this.obstacles,
      boardObstacles: this.obstacles,
      allowViaInPad: this.params.allowViaInPad,
      fixedHdRoutes: regionalCopperRoutes,
      preservePhysicalGeometry:
        hasImmutablePreload && regionalCopperRoutes.length > 0,
      immutableHdRoutes: regionalCopperRoutes.filter(
        (route) =>
          ("isFixed" in route && route.isFixed === true) ||
          ("isThroughObstacle" in route && route.isThroughObstacle === true) ||
          (hasImmutablePreload &&
            (movableFixedRouteConnectionNames.has(route.connectionName) ||
              completedRoutes.includes(route))),
      ),
      movablePreloadedConnectionNames: movableFixedRouteConnectionNames,
      movablePreloadedRouteSections: hasImmutablePreload
        ? [...this.activeFallbackFixedRouteSections].map(
            ([connectionName, section]) => ({
              connectionName,
              routes: section.sourceRoutes,
            }),
          )
        : undefined,
      viaToPadClearance: this.viaToPadClearance,
      layerCount: this.layerCount,
      allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
    })
    if (!isPromotedAttempt) {
      this.stats.fallbackNodeCount =
        Number(this.stats.fallbackNodeCount ?? 0) + 1
    } else {
      this.stats.promotedFallbackAttemptCount =
        Number(this.stats.promotedFallbackAttemptCount ?? 0) + 1
      this.stats.promotedFixedRouteCount =
        Number(this.stats.promotedFixedRouteCount ?? 0) +
        newlyPromotedFixedRouteCount
    }
  }

  private finishRegionalFallback(): void {
    if (!this.activeFallbackSolver) return
    if (!this.activeNode) {
      throw new Error(
        "Pipeline9 cannot finish a regional fallback without an active node",
      )
    }

    this.recordRegionalCandidateRejections()

    const newRoutes: HighDensityIntraNodeRoute[] = []
    const replacementRoutesByConnectionName = new Map<
      string,
      HighDensityRoute[]
    >()

    for (const route of this.activeFallbackSolver.getOutput()) {
      if (!this.activeFallbackFixedRouteSections.has(route.connectionName)) {
        newRoutes.push(route)
        continue
      }
      const replacementRoutes =
        replacementRoutesByConnectionName.get(route.connectionName) ?? []
      replacementRoutes.push(route)
      replacementRoutesByConnectionName.set(
        route.connectionName,
        replacementRoutes,
      )
    }

    const pendingFixedRouteReplacements: Array<{
      connectionName: string
      section: FixedRouteSection
      replacement: PreloadedHighDensityRoute
      mutatedSegments: boolean[]
      replacementProducedSegment: boolean
    }> = []
    const unchangedFixedRouteSections: FixedRouteSection[] = []
    for (const [connectionName, section] of this
      .activeFallbackFixedRouteSections) {
      const replacementRoutes =
        replacementRoutesByConnectionName.get(connectionName) ?? []
      if (replacementRoutes.length === 0) {
        // Grid-based regional solvers can merge same-net sections that occupy
        // the same cells. Keep omitted fixed copper unchanged, then include it
        // in the conflict check below before accepting the candidate routes.
        unchangedFixedRouteSections.push(section)
        continue
      }
      if (replacementRoutes.length > 1) {
        this.error = `Pipeline9 regional fallback expected one replacement for fixed route "${connectionName}", got ${replacementRoutes.length}`
        this.failed = true
        return
      }
      const splicedRoute = spliceFixedRouteSectionWithMutationMask({
        section,
        replacement: replacementRoutes[0]!,
        sourceMutationMasks: this.preloadedTraceMutationMasks,
        replacementIsMutated: true,
      })
      pendingFixedRouteReplacements.push({
        connectionName,
        section,
        replacement: splicedRoute.route,
        mutatedSegments: splicedRoute.mutatedSegments,
        replacementProducedSegment: splicedRoute.replacementProducedSegment,
      })
    }

    const candidateRoutes: HighDensityRoute[] = [
      ...newRoutes,
      ...pendingFixedRouteReplacements.map(({ replacement }) => replacement),
    ]
    const fixedObstacleRoutes = [
      ...this.activeFallbackFixedObstacleRoutes,
      ...unchangedFixedRouteSections.flatMap((section) => section.sourceRoutes),
    ]
    const candidateBounds = getNodeBounds(
      this.activeFallbackSolver.params.nodeWithPortPoints,
      this.obstacleMargin + Math.max(this.traceWidth, this.viaDiameter) / 2,
    )
    const conflictingFixedRoutesByConnectionName = new Map<
      string,
      PreloadedHighDensityRoute
    >()
    for (const candidateRoute of candidateRoutes) {
      for (const fixedRoute of fixedObstacleRoutes) {
        if (
          arePipeline9RoutesOnSameNet(
            { left: candidateRoute, right: fixedRoute },
            this.connMap,
          )
        ) {
          continue
        }
        if (
          doPipeline9RoutesHaveCopperConflict({
            left: candidateRoute,
            right: fixedRoute,
            clearance: this.obstacleMargin,
            leftBounds: candidateBounds,
            layerCount: this.layerCount,
            allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
          })
        ) {
          conflictingFixedRoutesByConnectionName.set(
            fixedRoute.connectionName,
            fixedRoute,
          )
        }
      }
    }
    if (conflictingFixedRoutesByConnectionName.size > 0) {
      const conflictingConnectionNames = [
        ...conflictingFixedRoutesByConnectionName.keys(),
      ]
      const reconstructableConnectionNames = [
        ...conflictingFixedRoutesByConnectionName,
      ]
        .filter(
          ([, fixedRoute]) =>
            fixedRoute.isFixed !== true &&
            fixedRoute.isThroughObstacle !== true,
        )
        .map(([connectionName]) => connectionName)
      // Moving one proven blocker can expose another. Grow only by exact
      // conflicts from the latest candidate, so the retry stays finite and
      // every other preload remains immutable. Fixed native traces and
      // component-owned through-obstacle primitives are never movable.
      const promotedConnectionNames = new Set(
        this.activeFallbackPromotedFixedRouteConnectionNames,
      )
      for (const connectionName of reconstructableConnectionNames) {
        promotedConnectionNames.add(connectionName)
      }
      if (
        promotedConnectionNames.size ===
        this.activeFallbackPromotedFixedRouteConnectionNames.size
      ) {
        const immutableThroughObstacleConnectionNames = [
          ...conflictingFixedRoutesByConnectionName,
        ].flatMap(([connectionName, fixedRoute]) =>
          fixedRoute.isThroughObstacle === true ? [connectionName] : [],
        )
        this.error =
          immutableThroughObstacleConnectionNames.length > 0
            ? `Pipeline9 regional fallback conflicts with immutable through-obstacle route(s): ${immutableThroughObstacleConnectionNames.join(", ")}`
            : `Pipeline9 promoted regional fallback could not resolve immutable fixed route conflict(s): ${conflictingConnectionNames.join(", ")}`
        this.failed = true
        return
      }
      this.startRegionalFallback(promotedConnectionNames)
      return
    }

    const mutationRangeByTraceIndex = new Map<
      number,
      { start: number; end: number }
    >()
    for (const {
      section,
      replacementProducedSegment,
    } of pendingFixedRouteReplacements) {
      // A replacement whose two anchors are the same point can exactly delete
      // a hairpin without leaving any replacement copper. There is no local
      // segment or unchanged bridge to include in the simplification window.
      if (!replacementProducedSegment) continue
      for (const sourceRoute of section.sourceRoutes) {
        const routePositionStart = sourceRoute.preloadedRoutePositionStart
        const routePositionEnd = sourceRoute.preloadedRoutePositionEnd
        if (
          (routePositionStart === undefined) !==
          (routePositionEnd === undefined)
        ) {
          throw new Error(
            `Pipeline9 fixed route "${sourceRoute.connectionName}" has incomplete route-position metadata`,
          )
        }
        // Direct high-density callers may supply legacy fixed routes without
        // serialized positions. Their stable route index is the supported
        // ordering coordinate; full Pipeline9 inputs always carry positions.
        const rangeStart = Math.min(
          routePositionStart ?? sourceRoute.preloadedRouteIndex,
          routePositionEnd ?? sourceRoute.preloadedRouteIndex,
        )
        const rangeEnd = Math.max(
          routePositionStart ?? sourceRoute.preloadedRouteIndex,
          routePositionEnd ?? sourceRoute.preloadedRouteIndex,
        )
        const existingRange = mutationRangeByTraceIndex.get(
          sourceRoute.preloadedTraceIndex,
        )
        mutationRangeByTraceIndex.set(sourceRoute.preloadedTraceIndex, {
          start: Math.min(existingRange?.start ?? rangeStart, rangeStart),
          end: Math.max(existingRange?.end ?? rangeEnd, rangeEnd),
        })
      }
    }
    for (const {
      connectionName,
      section,
      replacement,
      mutatedSegments,
    } of pendingFixedRouteReplacements) {
      this.fixedRouteReplacements.set(connectionName, replacement)
      this.preloadedTraceMutationMasks.set(connectionName, mutatedSegments)
      for (const sourceRoute of section.sourceRoutes.slice(1)) {
        this.removedFixedRouteConnectionNames.add(sourceRoute.connectionName)
        this.preloadedTraceMutationMasks.delete(sourceRoute.connectionName)
      }
    }

    // Capture the accepted regional envelope immediately against the
    // post-splice geometry. Segment masks are carried by later splices, so a
    // future fallback never has to replay this node's now-stale bounds.
    const postSpliceProblem = createRegionalFallbackProblem(
      {
        ...normalizePipeline9NodeRootConnectionNames(
          this.activeFallbackSolver.params.nodeWithPortPoints,
          this.connMap,
        ),
        portPoints: [],
        portPointsInPairs: [],
        availableZ: Array.from({ length: this.layerCount }, (_, z) => z),
      },
      this.getUpdatedFixedHdRoutes(),
    )
    const markedTraceIndexes = new Set<number>()
    for (const section of postSpliceProblem.fixedRouteSectionsByConnectionName.values()) {
      const firstSourceRoute = section.sourceRoutes[0]
      if (!firstSourceRoute) continue
      const mutationRange = mutationRangeByTraceIndex.get(
        firstSourceRoute.preloadedTraceIndex,
      )
      if (!mutationRange) continue
      for (const [
        sourceRouteIndex,
        sourceRoute,
      ] of section.sourceRoutes.entries()) {
        const start =
          sourceRoute.preloadedRoutePositionStart ??
          sourceRoute.preloadedRouteIndex
        const end =
          sourceRoute.preloadedRoutePositionEnd ??
          sourceRoute.preloadedRouteIndex
        const sourceRange = {
          start: Math.min(start, end),
          end: Math.max(start, end),
        }
        const sourceIsPoint = sourceRange.start === sourceRange.end
        const mutationIsPoint = mutationRange.start === mutationRange.end
        const overlapsMutation =
          sourceIsPoint || mutationIsPoint
            ? sourceRange.start <= mutationRange.end &&
              mutationRange.start <= sourceRange.end
            : sourceRange.start < mutationRange.end &&
              mutationRange.start < sourceRange.end
        if (!overlapsMutation) continue
        markedTraceIndexes.add(firstSourceRoute.preloadedTraceIndex)
        const mask = [
          ...(this.preloadedTraceMutationMasks.get(
            sourceRoute.connectionName,
          ) ?? Array(sourceRoute.route.length - 1).fill(false)),
        ]
        if (mask.length !== sourceRoute.route.length - 1) {
          throw new Error(
            `Pipeline9 fixed route mutation mask for "${sourceRoute.connectionName}" has ${mask.length} segments, expected ${sourceRoute.route.length - 1}`,
          )
        }
        const firstSegmentIndex =
          sourceRouteIndex === 0 ? section.start.segmentIndex : 0
        const lastSegmentIndex =
          sourceRouteIndex === section.sourceRoutes.length - 1
            ? section.end.segmentIndex
            : sourceRoute.route.length - 2
        for (
          let segmentIndex = firstSegmentIndex;
          segmentIndex <= lastSegmentIndex;
          segmentIndex++
        ) {
          mask[segmentIndex] = true
        }
        this.preloadedTraceMutationMasks.set(sourceRoute.connectionName, mask)
      }
    }
    for (const preloadedTraceIndex of mutationRangeByTraceIndex.keys()) {
      if (!markedTraceIndexes.has(preloadedTraceIndex)) {
        throw new Error(
          `Pipeline9 could not capture accepted mutation provenance for trace ${preloadedTraceIndex}`,
        )
      }
    }

    const reroutedFixedRouteCount = pendingFixedRouteReplacements.reduce(
      (count, { section }) => count + section.sourceRoutes.length,
      0,
    )
    this.stats.reroutedFixedRouteCount =
      Number(this.stats.reroutedFixedRouteCount ?? 0) + reroutedFixedRouteCount
    this.stats.reroutedFixedRouteSectionCount =
      Number(this.stats.reroutedFixedRouteSectionCount ?? 0) +
      pendingFixedRouteReplacements.length
    if (this.activeRegionalContext) {
      const context = this.activeRegionalContext
      const nodeIds = new Set(
        context.nodes.map((node) => node.capacityMeshNodeId),
      )
      const queuedCount = this.unsolvedNodePortPoints.length
      this.unsolvedNodePortPoints.splice(
        0,
        this.unsolvedNodePortPoints.length,
        ...this.unsolvedNodePortPoints.filter(
          (node) => !nodeIds.has(node.capacityMeshNodeId),
        ),
      )
      this.stats.solvedNodeCount +=
        queuedCount - this.unsolvedNodePortPoints.length
      this.routes.splice(
        0,
        this.routes.length,
        ...this.routes.filter((route) => {
          if (!nodeIds.has(this.completedRouteNodeIds.get(route)!)) return true
          this.completedRouteNodeIds.delete(route)
          return false
        }),
      )
      for (const nodeId of nodeIds) this.plannedNodes.delete(nodeId)
      this.plannedNodes.set(
        context.plannedNode.capacityMeshNodeId,
        context.plannedNode,
      )
      this.reservedTerminals = context.reservedTerminals
      this.activeNode = context.plannedNode
    }
    this.finishActiveNode(newRoutes)
  }

  private recordRegionalCandidateRejections(): void {
    if (!this.activeFallbackSolver) return
    const regionalStats = this.activeFallbackSolver.stats
    this.stats.regionalPreloadedViaCandidateRejectionCount =
      Number(this.stats.regionalPreloadedViaCandidateRejectionCount ?? 0) +
      Number(regionalStats.preloadedViaCandidateRejectionCount ?? 0)
    this.stats.regionalForceImproveCandidateRejectionCount =
      Number(this.stats.regionalForceImproveCandidateRejectionCount ?? 0) +
      Number(regionalStats.forceImproveCandidateRejectionCount ?? 0)
    this.stats.regionalRepairCandidateRejectionCount =
      Number(this.stats.regionalRepairCandidateRejectionCount ?? 0) +
      Number(regionalStats.repairCandidateRejectionCount ?? 0)
  }

  protected finishRegularSolverFailure(error: string): void {
    this.activeFallbackReason = `regular high-density routing failed: ${error}`
    this.activeRegularSolver = null
    if (!this.enableRegionalFallback) {
      this.error = `Pipeline9 ${this.activeFallbackReason}`
      this.failed = true
      this.activeNode = null
      return
    }
    this.startRegionalFallback()
  }

  private initializeBgaEscapeRouting(): void {
    const board = this.params.bgaEscapeBoard
    if (
      !board ||
      !this.params.fixedHdRoutes.some((route) => route.isFixed === true)
    )
      return
    const input = getBgaEscapeRoutingInput(board)
    if (!input) return
    this.bgaEscapeAttempt = {
      board,
      solver: new BgaEscapeRoutingSolver(input),
    }
  }

  override _step(): void {
    if (this.iterations === 1) this.initializeBgaEscapeRouting()
    if (this.bgaEscapeAttempt) {
      this.stepBgaEscapeRouting(this.bgaEscapeAttempt)
      return
    }
    this.stepNodeRouting()
    this.activeSubSolver =
      this.activeFallbackSolver ??
      this.activeRegularSolver ??
      this.activeB01Solver
  }

  computeProgress(): number {
    if (this.solved) return 1
    const nodeCount = Number(this.stats.nodeCount)
    if (nodeCount === 0) return 0
    const activeProgress = Math.max(
      0,
      Math.min(1, this.activeSubSolver?.progress ?? 0),
    )
    return Math.max(
      this.progress,
      (Number(this.stats.solvedNodeCount) + activeProgress) / nodeCount,
    )
  }

  private stepBgaEscapeRouting(attempt: BgaEscapeAttempt): void {
    const { board, solver } = attempt
    this.activeSubSolver = solver
    solver.step()
    if (
      solver.failed &&
      (solver.failure === "grid_budget" ||
        solver.failure === "terminal_outside_grid" ||
        solver.failure === "no_via_site")
    ) {
      // Unsupported local escapes do not select the BGA strategy.
      this.bgaEscapeAttempt = undefined
      this.activeSubSolver = null
      return
    }
    if (!solver.solved && !solver.failed) return

    this.activeSubSolver = null
    if (solver.solved) {
      const routes = getBgaEscapeHdRoutes({
        inputSrj: board.inputSrj,
        pointPairs: board.pointPairs!,
        traces: solver.getOutput(),
      })
      if (routes) {
        // This plan covers the original point pairs across node boundaries.
        this.routes.splice(0, this.routes.length, ...routes)
        this.unsolvedNodePortPoints.length = 0
        this.stats.bgaEscapeRoutedPointPairs = routes.length
        this.solved = true
        return
      }
    }
    this.failed = true
    this.error = `BGA escape routing: ${solver.error ?? "candidate violates board clearance"}`
  }

  private stepNodeRouting(): void {
    if (this.activeFallbackSolver) {
      this.activeFallbackSolver.step()
      if (this.activeFallbackSolver.failed) {
        this.recordRegionalCandidateRejections()
        const regionalError = [
          `Pipeline9 primary high-density routing failed: ${this.activeFallbackReason ?? "unknown error"}`,
          `regional fallback failed: ${this.activeFallbackSolver.error ?? "unknown error"}`,
        ].join("; ")
        this.error = regionalError
        this.failed = true
        this.activeFallbackSolver = null
        this.activeFallbackFixedRouteSections.clear()
        this.activeFallbackFixedObstacleRoutes = []
        this.activeFallbackPromotedFixedRouteConnectionNames.clear()
        this.activeNode = null
        return
      }
      if (!this.activeFallbackSolver.solved) return

      this.finishRegionalFallback()
      return
    }

    if (this.activeRegularSolver) {
      this.activeRegularSolver.step()
      if (this.activeRegularSolver.failed) {
        this.finishRegularSolverFailure(
          this.activeRegularSolver.error ?? "unknown error",
        )
        return
      }
      if (!this.activeRegularSolver.solved) return

      this.finishActiveNode(this.activeRegularSolver.routes)
      return
    }

    if (this.activeB01Solver) {
      this.activeB01Solver.step()
      if (this.activeB01Solver.failed) {
        this.failedSolvers.push(this.activeB01Solver)
        this.activeFallbackReason = `B01 failed: ${this.activeB01Solver.error ?? "unknown error"}`
        this.activeB01Solver = null
        if (!this.enableRegionalFallback) {
          this.error = `Pipeline9 ${this.activeFallbackReason}`
          this.failed = true
          this.activeNode = null
          return
        }
        this.startRegionalFallback()
        return
      }
      if (!this.activeB01Solver.solved) return

      this.finishActiveNode(this.activeB01Solver.getOutput())
      return
    }

    const node = this.unsolvedNodePortPoints.pop()
    if (!node) {
      this.solved = true
      return
    }

    const nodeBounds = getNodeBounds(node, this.obstacleMargin)
    const routedCopperRadius = Math.max(this.traceWidth, this.viaDiameter) / 2
    const fixedObstacles = this.getUpdatedFixedHdRoutes()
      .filter((route) =>
        routeOverlapsNode(route, node, nodeBounds, routedCopperRadius, this),
      )
      .flatMap((route) => convertFixedRouteToB01Obstacles(route, node, this))
    this.stats.fixedObstacleUses =
      Number(this.stats.fixedObstacleUses ?? 0) + fixedObstacles.length
    if (fixedObstacles.length === 0 && !this.params.b01RepairOptions) {
      this.startRegularSolver(node)
      return
    }

    const boardObstacles = (
      this.includeBoardObstacles ? this.obstacles : []
    ).filter((obstacle) => obstacleOverlapsNode(obstacle, nodeBounds))
    this.stats.boardObstacleUses =
      Number(this.stats.boardObstacleUses ?? 0) + boardObstacles.length

    this.activeNode = node
    if (node.width > 15 || node.height > 15) {
      this.activeFallbackReason = `B01 node "${node.capacityMeshNodeId}" exceeds the 15x15mm routing limit (${node.width}x${node.height}mm)`
      this.startRegionalFallback()
      return
    }

    const normalizedNode = normalizePipeline9NodeRootConnectionNames(
      node,
      this.connMap,
    )
    let obstacleClearanceMargin = 0.15
    if (this.fixedHdRoutes.some((route) => route.isFixed === true)) {
      obstacleClearanceMargin = this.obstacleMargin
    }
    this.stats.b01NodeCount = Number(this.stats.b01NodeCount ?? 0) + 1
    // Small cells still need enough samples to represent a narrow legal
    // centerline channel between fixed barrels, even when the wire is wider.
    const targetCellSize = Math.min(
      this.traceWidth,
      Math.min(node.width, node.height) / 16,
    )
    const resolutionScale =
      2 **
      Math.max(
        0,
        Math.ceil(
          Math.log2(defaultB01Params.highResolutionCellSize / targetCellSize),
        ),
      )
    const hasFixedCopper = this.fixedHdRoutes.some(
      (route) => route.isFixed === true,
    )
    this.activeB01Solver = new HighDensitySolverB01({
      ...defaultB01Params,
      highResolutionCellSize:
        defaultB01Params.highResolutionCellSize / resolutionScale,
      highResolutionCellThickness:
        defaultB01Params.highResolutionCellThickness * resolutionScale,
      nodeWithPortPoints: normalizedNode as B01NodeWithPortPoints,
      boardGeometry: this.boardGeometry,
      obstacles: [
        ...fixedObstacles,
        ...(hasFixedCopper
          ? []
          : boardObstacles
              .map((obstacle) =>
                convertObstacleToB01Obstacle({
                  obstacle,
                  node,
                  connMap: this.connMap,
                  layerCount: this.layerCount,
                }),
              )
              .filter(
                (obstacle): obstacle is HighDensityRectObstacle =>
                  obstacle !== undefined,
              )),
      ] as HighDensityObstacle[],
      staticSegmentValidator:
        this.includeBoardObstacles && hasFixedCopper
          ? createIntraNodeSegmentValidator({
              fixedHdRoutes: [
                ...this.getUpdatedFixedHdRoutes(),
                ...(hasFixedCopper ? this.routes : []),
              ],
              reservedTerminals: hasFixedCopper
                ? this.reservedTerminals
                : undefined,
              obstacles: this.obstacles,
              connMap: this.connMap,
              layerCount: this.layerCount,
              clearance: this.obstacleMargin,
              allowViaInPad: this.params.allowViaInPad,
              allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
            })
          : undefined,
      viaDiameter: this.viaDiameter,
      viaMinDistFromBorder: this.viaDiameter / 2,
      traceThickness: this.traceWidth,
      traceMargin: this.obstacleMargin,
      obstacleClearanceMargin,
      ...this.params.b01RepairOptions,
      effort: this.effort,
    })
    if (this.maxB01Rips !== undefined) {
      this.activeB01Solver.MAX_RIPS = this.maxB01Rips
    }
  }

  override visualize(): GraphicsObject {
    return (
      this.bgaEscapeAttempt?.solver.visualize() ??
      this.activeFallbackSolver?.visualize() ??
      this.activeRegularSolver?.visualize() ??
      this.activeB01Solver?.visualize() ?? {
        lines: this.routes.flatMap((route) =>
          route.route.slice(0, -1).map((point, pointIndex) => ({
            points: [point, route.route[pointIndex + 1]!],
            strokeWidth: route.traceThickness,
            layer: `z${point.z}`,
            label: route.connectionName,
          })),
        ),
        points: [],
        rects: [],
        circles: [],
      }
    )
  }
}
