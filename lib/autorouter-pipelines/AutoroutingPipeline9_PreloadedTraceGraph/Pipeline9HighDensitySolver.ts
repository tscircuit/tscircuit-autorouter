import {
  type NodeWithPortPoints as B01NodeWithPortPoints,
  type HighDensityObstacle,
  type HighDensityRectObstacle,
  type HighDensityRouteObstacle,
  HighDensitySolverB01,
  defaultB01Params,
} from "@tscircuit/high-density-b01"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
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
import { Pipeline9HighDensityBatchSolver } from "./Pipeline9HighDensityBatchSolver"
import { Pipeline9RegionalFallbackSolver } from "./Pipeline9RegionalFallbackSolver"
import { Pipeline9RegularNodeSolver } from "./Pipeline9RegularNodeSolver"
import type { PreloadedHighDensityRoute } from "./convertPreloadedTraceToHdRoutes"
import { doesObstacleOverlapPipeline9Bounds } from "./doesObstacleOverlapPipeline9Bounds"
import { doesPipeline9RouteJoinItsPorts } from "./doesPipeline9RouteJoinItsPorts"
import type { CompletedBoardPlan } from "./getBgaEscapeHdRoutes"
import { getPipeline9DirectNodeRoutes } from "./getPipeline9DirectNodeRoutes"
import {
  arePipeline9RoutesOnSameNet,
  doPipeline9RoutesHaveCopperConflict,
  getPipeline9RouteCopperGeometry,
} from "./pipeline9FixedRouteCopper"
import {
  type FixedRouteSection,
  createRegionalFallbackProblem,
  spliceFixedRouteSectionWithMutationMask,
} from "./pipeline9RegionalFallback"
import {
  addTerminalPcbPortIds,
  preparePreloadedTerminalRoutes,
} from "./pipeline9TerminalRoutes"

export type Pipeline9HighDensitySolverParams = {
  nodePortPoints: NodeWithPortPoints[]
  completedBoardPlan?: CompletedBoardPlan
  fixedHdRoutes: PreloadedHighDensityRoute[]
  connMap: ConnectivityMap
  colorMap?: Record<string, string>
  obstacles: Obstacle[]
  boardGeometry?: HighDensityBoardGeometry
  layerCount: number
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

const SPATIAL_INDEX_CELL_SIZE_MM = 4

const getCellCoordinate = (value: number): number =>
  Math.floor(value / SPATIAL_INDEX_CELL_SIZE_MM)

const getCellKey = (cellX: number, cellY: number): string => `${cellX},${cellY}`

const getBoundsCellKeys = (bounds: NodeBounds): string[] => {
  const minCellX = getCellCoordinate(bounds.minX)
  const maxCellX = getCellCoordinate(bounds.maxX)
  const minCellY = getCellCoordinate(bounds.minY)
  const maxCellY = getCellCoordinate(bounds.maxY)
  const keys: string[] = []
  for (let cellX = minCellX; cellX <= maxCellX; cellX++) {
    for (let cellY = minCellY; cellY <= maxCellY; cellY++) {
      keys.push(getCellKey(cellX, cellY))
    }
  }
  return keys
}

const getFixedRouteCopperBounds = (
  route: PreloadedHighDensityRoute,
): NodeBounds | null => {
  if (route.route.length === 0) return null
  const radius = Math.max(route.traceThickness, route.viaDiameter) / 2
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const point of route.route) {
    minX = Math.min(minX, point.x - radius)
    maxX = Math.max(maxX, point.x + radius)
    minY = Math.min(minY, point.y - radius)
    maxY = Math.max(maxY, point.y + radius)
  }
  for (const via of route.vias) {
    minX = Math.min(minX, via.x - radius)
    maxX = Math.max(maxX, via.x + radius)
    minY = Math.min(minY, via.y - radius)
    maxY = Math.max(maxY, via.y + radius)
  }
  return { minX, maxX, minY, maxY }
}

const getObstacleEnvelopeBounds = (obstacle: Obstacle): NodeBounds => {
  const rotationRadians = ((obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rotationRadians))
  const sin = Math.abs(Math.sin(rotationRadians))
  const rawHalfWidth = obstacle.width / 2
  const rawHalfHeight = obstacle.height / 2
  const halfWidth = Math.max(
    rawHalfWidth,
    rawHalfWidth * cos + rawHalfHeight * sin,
  )
  const halfHeight = Math.max(
    rawHalfHeight,
    rawHalfWidth * sin + rawHalfHeight * cos,
  )
  return {
    minX: obstacle.center.x - halfWidth,
    maxX: obstacle.center.x + halfWidth,
    minY: obstacle.center.y - halfHeight,
    maxY: obstacle.center.y + halfHeight,
  }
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
  allowBlindAndBuriedVias?: boolean
  priorityDagSearch?: boolean
  priorityDiagnostics?: Record<string, number>
  captureSearchDebug?: boolean
  layerCount: number
  /** Try exact straight routes first; see Pipeline9RegularNodeSolver. */
  tryDirectRoutes: boolean
}

/**
 * Creates the regular high-density configuration. The priority policy is
 * explicit and requires the caller's full drill context. Projected
 * network requests leave it disabled; owned local routing supplies that context.
 */
export const createPipeline9RegularNodeSolver = ({
  nodeWithPortPoints,
  connMap,
  colorMap,
  viaDiameter,
  viaHoleDiameter,
  minViaHoleEdgeToViaHoleEdgeClearance,
  allowBlindAndBuriedVias,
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
  tryDirectRoutes,
}: Pipeline9RegularNodeSolverParams): HighDensitySolver =>
  new Pipeline9RegularNodeSolver({
    tryDirectRoutes,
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
  })

/**
 * Uses Pipeline7's detailed solver for ordinary nodes and B01 where local
 * preloaded copper must remain a layer-aware obstacle. If B01 cannot finish,
 * the regional adapter reroutes and splices only the intersecting preload.
 */
export class Pipeline9HighDensitySolver extends BaseSolver {
  readonly fixedHdRoutes: PreloadedHighDensityRoute[]
  /**
   * Some preloaded copper is fixed. Only then are nodes first tried with
   * exact straight routes; other boards route their nodes as they always have.
   */
  protected readonly hasImmutableCopper: boolean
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
  /** The node whose routing failed, when a single node stopped the solver. */
  failedNode?: NodeWithPortPoints

  private asyncRunning = false
  private readonly hasFixedFlaggedRoute: boolean
  private readonly fixedRouteIndexByConnectionName = new Map<string, number>()
  private readonly fixedRouteCellIndexes = new Map<string, Set<number>>()
  private readonly fixedRouteCellKeysByIndex = new Map<number, string[]>()
  private readonly obstacleCellIndexes = new Map<string, number[]>()

  constructor(private readonly params: Pipeline9HighDensitySolverParams) {
    super()
    this.connMap = params.connMap
    this.fixedHdRoutes = preparePreloadedTerminalRoutes(params)
    this.hasImmutableCopper = this.fixedHdRoutes.some(
      (route) => route.isFixed === true,
    )
    this.hasFixedFlaggedRoute = this.hasImmutableCopper
    this.colorMap = params.colorMap ?? {}
    this.obstacles = params.obstacles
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
    for (const [routeIndex, route] of this.fixedHdRoutes.entries()) {
      this.fixedRouteIndexByConnectionName.set(route.connectionName, routeIndex)
      this.indexFixedRouteAt(routeIndex, route)
    }
    for (const [obstacleIndex, obstacle] of this.obstacles.entries()) {
      for (const cellKey of getBoundsCellKeys(
        getObstacleEnvelopeBounds(obstacle),
      )) {
        const bucket = this.obstacleCellIndexes.get(cellKey)
        if (bucket) {
          bucket.push(obstacleIndex)
        } else {
          this.obstacleCellIndexes.set(cellKey, [obstacleIndex])
        }
      }
    }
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
      directNodeCount: 0,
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
        this.asyncRunning = true
        let lastYield = performance.now()
        while (
          !this.solved &&
          !this.failed &&
          this.iterations < stopAtIteration
        ) {
          this.step()
          if (performance.now() - lastYield >= 16) {
            await new Promise<void>((resolve) => setTimeout(resolve, 0))
            lastYield = performance.now()
          }
        }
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
        completedBoardPlan: _completedBoardPlan,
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
    if (this.solved && this.params.completedBoardPlan) return this.routes
    return undefined
  }

  private indexFixedRouteAt(
    routeIndex: number,
    route: PreloadedHighDensityRoute | null,
  ): void {
    const previousKeys = this.fixedRouteCellKeysByIndex.get(routeIndex)
    if (previousKeys) {
      for (const cellKey of previousKeys) {
        const bucket = this.fixedRouteCellIndexes.get(cellKey)
        if (!bucket) continue
        bucket.delete(routeIndex)
        if (bucket.size === 0) this.fixedRouteCellIndexes.delete(cellKey)
      }
      this.fixedRouteCellKeysByIndex.delete(routeIndex)
    }
    if (!route) return
    const bounds = getFixedRouteCopperBounds(route)
    if (!bounds) return
    const keys = getBoundsCellKeys(bounds)
    this.fixedRouteCellKeysByIndex.set(routeIndex, keys)
    for (const cellKey of keys) {
      let bucket = this.fixedRouteCellIndexes.get(cellKey)
      if (!bucket) {
        bucket = new Set<number>()
        this.fixedRouteCellIndexes.set(cellKey, bucket)
      }
      bucket.add(routeIndex)
    }
  }

  private reindexFixedRouteByConnectionName(connectionName: string): void {
    const routeIndex = this.fixedRouteIndexByConnectionName.get(connectionName)
    if (routeIndex === undefined) return
    if (this.removedFixedRouteConnectionNames.has(connectionName)) {
      this.indexFixedRouteAt(routeIndex, null)
      return
    }
    const currentRoute =
      this.fixedRouteReplacements.get(connectionName) ??
      this.fixedHdRoutes[routeIndex]!
    this.indexFixedRouteAt(routeIndex, currentRoute)
  }

  private getCandidateFixedHdRoutes(
    bounds: NodeBounds,
    extraConnectionNames?: ReadonlySet<string>,
  ): PreloadedHighDensityRoute[] {
    if (this.fixedHdRoutes.length === 0) return []
    const candidateIndexes = new Set<number>()
    for (const cellKey of getBoundsCellKeys(bounds)) {
      const bucket = this.fixedRouteCellIndexes.get(cellKey)
      if (!bucket) continue
      for (const routeIndex of bucket) {
        candidateIndexes.add(routeIndex)
      }
    }
    if (extraConnectionNames) {
      for (const connectionName of extraConnectionNames) {
        const routeIndex =
          this.fixedRouteIndexByConnectionName.get(connectionName)
        if (routeIndex !== undefined) candidateIndexes.add(routeIndex)
      }
    }
    if (candidateIndexes.size === 0) return []
    return [...candidateIndexes]
      .sort((left, right) => left - right)
      .flatMap((routeIndex) => {
        const baseRoute = this.fixedHdRoutes[routeIndex]!
        if (this.removedFixedRouteConnectionNames.has(baseRoute.connectionName))
          return []
        return [
          this.fixedRouteReplacements.get(baseRoute.connectionName) ??
            baseRoute,
        ]
      })
  }

  private getCandidateBoardObstacles(bounds: NodeBounds): Obstacle[] {
    if (this.obstacles.length === 0) return []
    const candidateIndexes = new Set<number>()
    for (const cellKey of getBoundsCellKeys(bounds)) {
      const bucket = this.obstacleCellIndexes.get(cellKey)
      if (!bucket) continue
      for (const obstacleIndex of bucket) {
        candidateIndexes.add(obstacleIndex)
      }
    }
    if (candidateIndexes.size === 0) return []
    return [...candidateIndexes]
      .sort((left, right) => left - right)
      .map((obstacleIndex) => this.obstacles[obstacleIndex]!)
  }

  getUpdatedFixedHdRoutes(): PreloadedHighDensityRoute[] {
    return this.fixedHdRoutes.flatMap((route) => {
      if (this.removedFixedRouteConnectionNames.has(route.connectionName)) {
        return []
      }
      return [this.fixedRouteReplacements.get(route.connectionName) ?? route]
    })
  }

  protected finishActiveNode(routes: HighDensityIntraNodeRoute[]): void {
    const solvedRoutes = this.activeNode
      ? restoreRootConnectionNames(routes, this.activeNode)
      : routes
    this.routes.push(
      ...(this.preserveTerminalPcbPortIds && this.activeNode
        ? addTerminalPcbPortIds({
            routes: solvedRoutes,
            portPoints: this.activeNode.portPoints,
            connMap: this.connMap,
          })
        : solvedRoutes),
    )
    this.stats.solvedNodeCount = Number(this.stats.solvedNodeCount ?? 0) + 1
    this.activeB01Solver = null
    this.activeRegularSolver = null
    this.activeFallbackSolver = null
    this.activeFallbackFixedRouteSections.clear()
    this.activeFallbackFixedObstacleRoutes = []
    this.activeFallbackPromotedFixedRouteConnectionNames.clear()
    this.activeFallbackReason = null
    this.activeNode = null
  }

  protected startRegularSolver(node: NodeWithPortPoints): void {
    this.activeNode = node
    this.activeRegularSolver = createPipeline9RegularNodeSolver({
      nodeWithPortPoints: node,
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
      tryDirectRoutes: this.hasImmutableCopper,
    })
    this.stats.regularNodeCount = Number(this.stats.regularNodeCount ?? 0) + 1
  }

  /** Finishes the node when exact straight routes exist for all of it. */
  private solveNodeDirectly(
    node: NodeWithPortPoints,
    nearbyFixedRoutes: HighDensityRoute[],
  ): boolean {
    // A trace on the node boundary still needs its own half width.
    const obstacleBounds = getNodeBounds(
      node,
      this.obstacleMargin + Math.max(this.traceWidth, this.viaDiameter) / 2,
    )
    // Completed neighbours can reach into the node like preloaded copper.
    const completedBounds = getNodeBounds(node, this.obstacleMargin)
    const nearbyCompletedRoutes = this.routes.filter((route) =>
      routeOverlapsNode(
        route,
        node,
        completedBounds,
        Math.max(this.traceWidth, this.viaDiameter) / 2,
        this,
      ),
    )
    const directRoutes = getPipeline9DirectNodeRoutes({
      node: normalizePipeline9NodeRootConnectionNames(node, this.connMap),
      nearbyRoutes: [...nearbyFixedRoutes, ...nearbyCompletedRoutes],
      nearbyObstacles: this.getCandidateBoardObstacles(obstacleBounds).filter(
        (obstacle) =>
          doesObstacleOverlapPipeline9Bounds(obstacle, obstacleBounds),
      ),
      connMap: this.connMap,
      traceWidth: this.traceWidth,
      viaDiameter: this.viaDiameter,
      clearance: this.obstacleMargin,
      viaToPadClearance: this.viaToPadClearance ?? this.obstacleMargin,
      layerCount: this.layerCount,
      allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
    })
    if (!directRoutes) return false
    this.stats.directNodeCount = Number(this.stats.directNodeCount ?? 0) + 1
    this.activeNode = node
    this.finishActiveNode(directRoutes)
    return true
  }

  private startRegionalFallback(
    promotedFixedRouteConnectionNames: ReadonlySet<string> = new Set(),
  ): void {
    if (!this.activeNode) {
      throw new Error(
        "Pipeline9 cannot start a regional fallback without an active node",
      )
    }

    const normalizedNode = normalizePipeline9NodeRootConnectionNames(
      this.activeNode,
      this.connMap,
    )
    const regionalNode = {
      ...normalizedNode,
      // The capacity path fixes each ordinary node to its assigned layers.
      // Once B01 has proved that assignment unroutable, the regional repair
      // must be able to add a legal layer transition; board obstacles still
      // constrain which of these layers it can actually use.
      availableZ: Array.from({ length: this.layerCount }, (_, z) => z),
    }
    const fixedHdRoutes = this.getUpdatedFixedHdRoutes()
    const hasImmutablePreload = this.hasImmutableCopper
    let fallbackProblem = createRegionalFallbackProblem(
      regionalNode,
      this.getCandidateFixedHdRoutes(
        getNodeBounds(regionalNode, 1e-6),
        promotedFixedRouteConnectionNames,
      ),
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
                this.traceWidth - 1e-6,
          ),
        )
    // Conflict checks include the copper clearance envelope. A promoted
    // centerline that only touches the node needs that same envelope to
    // produce a movable section instead of an isolated zero-length slice.
    if (
      hasOverlappingCut ||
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
        this.getCandidateFixedHdRoutes(
          getNodeBounds(regionalNode, 1e-6),
          promotedFixedRouteConnectionNames,
        ),
        promotedFixedRouteConnectionNames,
      )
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
      // Native-copper repairs can leave the mesh cell. Keep completed neighbors
      // in their physical frame along with the immutable preloaded paths.
      const regionalBounds = getNodeBounds(regionalNode, this.obstacleMargin)
      const routedCopperRoutes = this.routes.filter((route) =>
        routeOverlapsNode(
          route,
          regionalNode,
          regionalBounds,
          Math.max(this.traceWidth, this.viaDiameter) / 2,
          this,
        ),
      )
      regionalCopperRoutes = [...regionalCopperRoutes, ...routedCopperRoutes]
    }
    this.activeFallbackSolver = new Pipeline9RegionalFallbackSolver({
      captureSearchDebug: this.params.captureSearchDebug,
      nodeWithPortPoints: fallbackProblem.nodeWithPortPoints,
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
      fixedHdRoutes: regionalCopperRoutes,
      preservePhysicalGeometry:
        hasImmutablePreload && regionalCopperRoutes.length > 0,
      immutableHdRoutes: this.activeFallbackFixedObstacleRoutes.filter(
        (route) => route.isFixed === true || route.isThroughObstacle === true,
      ),
      boardImmutableHdRoutes: fixedHdRoutes.filter(
        (route) => route.isFixed === true,
      ),
      movablePreloadedConnectionNames: movableFixedRouteConnectionNames,
      viaToPadClearance: this.viaToPadClearance,
      layerCount: this.layerCount,
      allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
    })
    if (promotedFixedRouteConnectionNames.size === 0) {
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
      this.activeNode,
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
      this.reindexFixedRouteByConnectionName(connectionName)
      for (const sourceRoute of section.sourceRoutes.slice(1)) {
        this.removedFixedRouteConnectionNames.add(sourceRoute.connectionName)
        this.preloadedTraceMutationMasks.delete(sourceRoute.connectionName)
        this.reindexFixedRouteByConnectionName(sourceRoute.connectionName)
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
      this.getCandidateFixedHdRoutes(
        getNodeBounds(
          this.activeFallbackSolver.params.nodeWithPortPoints,
          1e-6,
        ),
      ),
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

  override _step(): void {
    const plan = this.params.completedBoardPlan
    if (plan) {
      this.routes.splice(0, this.routes.length, ...plan.routes)
      this.unsolvedNodePortPoints.length = 0
      if (plan.branchPairs) this.stats.routedBranches = plan.routes.length
      else this.stats.bgaEscapeRoutedPointPairs = plan.routes.length
      this.solved = true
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
        this.failedNode = this.activeNode ?? undefined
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
      // Ports that share one B01 grid cell can collapse a route to a point.
      if (
        this.activeB01Solver.solved &&
        this.activeB01Solver
          .getOutput()
          .some(
            (route) => !doesPipeline9RouteJoinItsPorts(route, this.activeNode!),
          )
      ) {
        this.activeB01Solver.solved = false
        this.activeB01Solver.failed = true
        this.activeB01Solver.error = "a route does not join its ports"
      }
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
    const nearbyFixedRoutes = this.getCandidateFixedHdRoutes(
      getNodeBounds(node, this.obstacleMargin + routedCopperRadius + 1e-6),
    ).filter((route) =>
      routeOverlapsNode(route, node, nodeBounds, routedCopperRadius, this),
    )
    const fixedObstacles = nearbyFixedRoutes.flatMap((route) =>
      convertFixedRouteToB01Obstacles(route, node, this),
    )
    this.stats.fixedObstacleUses =
      Number(this.stats.fixedObstacleUses ?? 0) + fixedObstacles.length
    // Here direct routes must also clear the preloaded copper and earlier
    // nodes; the regular solver tries them on the other nodes.
    if (
      this.hasImmutableCopper &&
      fixedObstacles.length > 0 &&
      !this.params.b01RepairOptions &&
      this.solveNodeDirectly(node, nearbyFixedRoutes)
    ) {
      return
    }
    if (fixedObstacles.length === 0 && !this.params.b01RepairOptions) {
      this.startRegularSolver(node)
      return
    }

    const boardObstacles = (
      this.includeBoardObstacles
        ? this.getCandidateBoardObstacles(nodeBounds)
        : []
    )
      .filter((obstacle) =>
        doesObstacleOverlapPipeline9Bounds(obstacle, nodeBounds),
      )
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
      )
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
    if (this.hasFixedFlaggedRoute) {
      obstacleClearanceMargin = this.obstacleMargin
    }
    this.stats.b01NodeCount = Number(this.stats.b01NodeCount ?? 0) + 1
    this.activeB01Solver = new HighDensitySolverB01({
      ...defaultB01Params,
      nodeWithPortPoints: normalizedNode as B01NodeWithPortPoints,
      boardGeometry: this.boardGeometry,
      obstacles: [
        ...fixedObstacles,
        ...boardObstacles,
      ] as HighDensityObstacle[],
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
      this.params.completedBoardPlan?.graphics ??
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
