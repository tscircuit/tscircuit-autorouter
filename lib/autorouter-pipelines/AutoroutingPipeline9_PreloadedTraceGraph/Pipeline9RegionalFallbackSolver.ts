import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import { RegionalForceImproveSolver } from "high-density-repair01"
import { BaseSolver } from "lib/solvers/BaseSolver"
import { Pipeline4HighDensityRepairSolver } from "lib/solvers/HighDensityRepairSolver/Pipeline4HighDensityRepairSolver"
import { HighDensitySolver } from "lib/solvers/HighDensitySolver/HighDensitySolver"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import type { CapacityMeshNodeId } from "lib/types/capacity-mesh-types"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import RBush from "rbush"
import { materializePipeline9HdRouteVias } from "./materializePipeline9HdRouteVias"
import {
  arePipeline9RoutesOnSameNet,
  doPipeline9RoutesHaveCopperConflict,
  getPipeline9RouteCopperGeometry,
} from "./pipeline9FixedRouteCopper"

type Pipeline9RegionalFallbackSolverParams = {
  nodeWithPortPoints: NodeWithPortPoints
  colorMap: Record<string, string>
  connMap: ConnectivityMap
  viaDiameter: number
  traceWidth: number
  obstacleMargin: number
  minClearance?: number
  viaCopperClearance?: number
  effort: number
  nodePfById?:
    | Map<CapacityMeshNodeId, number | null>
    | Record<string, number | null>
  obstacles: Obstacle[]
  boardObstacles?: Obstacle[]
  fixedHdRoutes?: HighDensityRoute[]
  preservePhysicalGeometry?: boolean
  immutableHdRoutes?: HighDensityRoute[]
  movablePreloadedConnectionNames?: ReadonlySet<string>
  viaToPadClearance?: number
  layerCount: number
  allowBlindAndBuriedVias?: boolean
  captureSearchDebug?: boolean
}

const getPointToObstacleDistance = (
  point: { x: number; y: number },
  obstacle: Obstacle,
): number => {
  if (obstacle.shape === "circle") {
    return Math.max(
      0,
      Math.hypot(point.x - obstacle.center.x, point.y - obstacle.center.y) -
        obstacle.width / 2,
    )
  }
  const rotationRadians =
    (-1 * (obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
  const offsetX = point.x - obstacle.center.x
  const offsetY = point.y - obstacle.center.y
  const localX =
    offsetX * Math.cos(rotationRadians) - offsetY * Math.sin(rotationRadians)
  const localY =
    offsetX * Math.sin(rotationRadians) + offsetY * Math.cos(rotationRadians)
  const outsideX = Math.max(Math.abs(localX) - obstacle.width / 2, 0)
  const outsideY = Math.max(Math.abs(localY) - obstacle.height / 2, 0)
  return Math.hypot(outsideX, outsideY)
}

const getObstacleZLayers = (
  obstacle: Obstacle,
  layerCount: number,
): number[] => {
  const existingZLayers = obstacle.__zLayers ?? obstacle.zLayers
  if (existingZLayers) return existingZLayers

  return obstacle.layers.map((layer) => mapLayerNameToZ(layer, layerCount))
}

export const isPipeline9ObstacleConnectedToRoute = ({
  obstacle,
  route,
  connMap,
}: {
  obstacle: Obstacle
  route: Pick<HighDensityRoute, "connectionName" | "rootConnectionName">
  connMap: ConnectivityMap
}): boolean => {
  if (isObstacleConnectedToRoute(obstacle, route, connMap)) return true
  if (!route.rootConnectionName) return false

  const routeNetId =
    connMap.getNetConnectedToId(route.connectionName) ??
    connMap.getNetConnectedToId(route.rootConnectionName) ??
    (connMap.netMap[route.rootConnectionName]
      ? route.rootConnectionName
      : undefined)
  if (!routeNetId) return false

  return obstacle.connectedTo.some((connectedId) => {
    const connectedNetId =
      connMap.getNetConnectedToId(connectedId) ??
      (connMap.netMap[connectedId] ? connectedId : undefined)
    return connectedNetId === routeNetId
  })
}

type IndexedImmutableRoute = {
  route: HighDensityRoute
  minX: number
  minY: number
  maxX: number
  maxY: number
}

type IndexedBoardObstacle = {
  obstacle: Obstacle
  zLayers: number[]
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const getRouteCopperBounds = (
  route: HighDensityRoute,
  {
    layerCount,
    allowBlindAndBuriedVias,
  }: { layerCount: number; allowBlindAndBuriedVias?: boolean },
): { minX: number; minY: number; maxX: number; maxY: number } | undefined => {
  const geometry = getPipeline9RouteCopperGeometry(route, {
    layerCount,
    allowBlindAndBuriedVias,
  })
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const segment of geometry.wireSegments) {
    const halfWidth = segment.width / 2
    minX = Math.min(
      minX,
      segment.start.x - halfWidth,
      segment.end.x - halfWidth,
    )
    maxX = Math.max(
      maxX,
      segment.start.x + halfWidth,
      segment.end.x + halfWidth,
    )
    minY = Math.min(
      minY,
      segment.start.y - halfWidth,
      segment.end.y - halfWidth,
    )
    maxY = Math.max(
      maxY,
      segment.start.y + halfWidth,
      segment.end.y + halfWidth,
    )
  }
  for (const via of geometry.viaSpans) {
    const radius = via.diameter / 2
    minX = Math.min(minX, via.center.x - radius)
    maxX = Math.max(maxX, via.center.x + radius)
    minY = Math.min(minY, via.center.y - radius)
    maxY = Math.max(maxY, via.center.y + radius)
  }
  if (!Number.isFinite(minX)) return undefined
  return { minX, minY, maxX, maxY }
}

const getObstacleBounds = (obstacle: Obstacle) => {
  if (obstacle.shape === "circle") {
    const radius = obstacle.width / 2
    return {
      minX: obstacle.center.x - radius,
      maxX: obstacle.center.x + radius,
      minY: obstacle.center.y - radius,
      maxY: obstacle.center.y + radius,
    }
  }
  const rotationRadians = ((obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rotationRadians))
  const sin = Math.abs(Math.sin(rotationRadians))
  const halfW = (cos * obstacle.width + sin * obstacle.height) / 2
  const halfH = (sin * obstacle.width + cos * obstacle.height) / 2
  return {
    minX: obstacle.center.x - halfW,
    maxX: obstacle.center.x + halfW,
    minY: obstacle.center.y - halfH,
    maxY: obstacle.center.y + halfH,
  }
}

const hasPreloadedViaToBoardObstacleConflict = ({
  routes,
  movablePreloadedConnectionNames,
  boardObstacleIndex,
  connMap,
  layerCount,
  viaToPadClearance,
  allowBlindAndBuriedVias,
}: {
  routes: HighDensityRoute[]
  movablePreloadedConnectionNames: ReadonlySet<string>
  boardObstacleIndex: RBush<IndexedBoardObstacle>
  connMap: ConnectivityMap
  layerCount: number
  viaToPadClearance: number
  allowBlindAndBuriedVias?: boolean
}): boolean =>
  routes.some((route) => {
    if (!movablePreloadedConnectionNames.has(route.connectionName)) {
      return false
    }
    const viaSpans = getPipeline9RouteCopperGeometry(route, {
      layerCount,
      allowBlindAndBuriedVias,
    }).viaSpans
    return viaSpans.some((via) => {
      const reach = via.diameter / 2 + viaToPadClearance
      const candidates = boardObstacleIndex.search({
        minX: via.center.x - reach - 1e-9,
        maxX: via.center.x + reach + 1e-9,
        minY: via.center.y - reach - 1e-9,
        maxY: via.center.y + reach + 1e-9,
      })
      return candidates.some(({ obstacle, zLayers }) => {
        if (!zLayers.some((z) => z >= via.minZ && z <= via.maxZ)) {
          return false
        }
        if (isPipeline9ObstacleConnectedToRoute({ obstacle, route, connMap }))
          return false
        return getPointToObstacleDistance(via.center, obstacle) < reach
      })
    })
  })

/** Runs the regular high-density cleanup pipeline for a B01 fallback region. */
export class Pipeline9RegionalFallbackSolver extends BaseSolver {
  readonly params: Pipeline9RegionalFallbackSolverParams
  readonly highDensitySolver: HighDensitySolver
  forceImproveSolver?: RegionalForceImproveSolver
  repairSolver?: Pipeline4HighDensityRepairSolver
  private validatedRoutes?: HighDensityRoute[]
  private readonly immutableRouteIndex?: RBush<IndexedImmutableRoute>
  private readonly boardObstacleIndex?: RBush<IndexedBoardObstacle>

  constructor(params: Pipeline9RegionalFallbackSolverParams) {
    super()
    this.params = params
    if (params.immutableHdRoutes && params.immutableHdRoutes.length > 0) {
      const entries: IndexedImmutableRoute[] = []
      for (const route of params.immutableHdRoutes) {
        const bounds = getRouteCopperBounds(route, {
          layerCount: params.layerCount,
          allowBlindAndBuriedVias: params.allowBlindAndBuriedVias,
        })
        if (bounds) {
          entries.push({ route, ...bounds })
        }
      }
      if (entries.length > 0) {
        this.immutableRouteIndex = new RBush<IndexedImmutableRoute>().load(
          entries,
        )
      }
    }
    if (params.boardObstacles && params.boardObstacles.length > 0) {
      const entries: IndexedBoardObstacle[] = params.boardObstacles.map(
        (obstacle) => ({
          obstacle,
          zLayers: getObstacleZLayers(obstacle, params.layerCount),
          ...getObstacleBounds(obstacle),
        }),
      )
      this.boardObstacleIndex = new RBush<IndexedBoardObstacle>().load(entries)
    }
    this.stats = {
      preloadedViaCandidateRejectionCount: 0,
      forceImproveCandidateRejectionCount: 0,
      repairCandidateRejectionCount: 0,
    }
    this.highDensitySolver = new HighDensitySolver({
      captureSearchDebug: params.captureSearchDebug ?? false,
      nodePortPoints: [params.nodeWithPortPoints],
      colorMap: params.colorMap,
      connMap: params.connMap,
      viaDiameter: params.viaDiameter,
      traceWidth: params.traceWidth,
      obstacleMargin: params.obstacleMargin,
      effort: params.effort,
      nodePfById: params.nodePfById,
      obstacles: params.obstacles,
      fixedHdRoutes: params.fixedHdRoutes,
      preservePhysicalGeometry: params.preservePhysicalGeometry,
      layerCount: params.layerCount,
      useGrowShrinkHighDensityIntraNodeSolver: true,
      rejectOverlappingTerminals: params.preservePhysicalGeometry,
      preserveTerminalPcbPortIds: false,
      growShrinkFallbackToInvalidGeometryOnFailure: false,
      growShrinkSolutionValidator: (routes): boolean =>
        this.validateCandidateWithCleanup(routes),
    })
    this.activeSubSolver = this.highDensitySolver
    this.MAX_ITERATIONS = 100e6 * params.effort
  }

  override getSolverName(): string {
    return "Pipeline9RegionalFallbackSolver"
  }

  private validateCandidateRoutes(routes: HighDensityRoute[]): boolean {
    if (this.immutableRouteIndex) {
      const margin = this.params.obstacleMargin + 1e-9
      for (const route of routes) {
        const bounds = getRouteCopperBounds(route, {
          layerCount: this.params.layerCount,
          allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
        })
        if (!bounds) continue
        const candidates = this.immutableRouteIndex.search({
          minX: bounds.minX - margin,
          maxX: bounds.maxX + margin,
          minY: bounds.minY - margin,
          maxY: bounds.maxY + margin,
        })
        for (const { route: fixedRoute } of candidates) {
          if (
            arePipeline9RoutesOnSameNet(
              { left: route, right: fixedRoute },
              this.params.connMap,
            )
          ) {
            continue
          }
          if (
            doPipeline9RoutesHaveCopperConflict({
              left: route,
              right: fixedRoute,
              clearance: this.params.obstacleMargin,
              layerCount: this.params.layerCount,
              allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
            })
          ) {
            return false
          }
        }
      }
    }
    const { movablePreloadedConnectionNames, viaToPadClearance } = this.params
    if (
      !this.boardObstacleIndex ||
      !movablePreloadedConnectionNames ||
      viaToPadClearance === undefined
    ) {
      return true
    }
    const hasViaConflict = hasPreloadedViaToBoardObstacleConflict({
      routes,
      movablePreloadedConnectionNames,
      boardObstacleIndex: this.boardObstacleIndex,
      connMap: this.params.connMap,
      layerCount: this.params.layerCount,
      allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
      viaToPadClearance,
    })
    if (hasViaConflict) {
      this.stats.preloadedViaCandidateRejectionCount =
        Number(this.stats.preloadedViaCandidateRejectionCount ?? 0) + 1
    }
    return !hasViaConflict
  }

  private validateCandidateWithCleanup(routes: HighDensityRoute[]): boolean {
    const routedCandidate = materializePipeline9HdRouteVias(routes)
    if (!this.validateCandidateRoutes(routedCandidate)) return false

    let fixedHdRoutes = this.params.fixedHdRoutes
    if (!this.params.preservePhysicalGeometry) fixedHdRoutes = undefined

    // Cleanup is part of a candidate: a legal raw route can move into a pad.
    // Reject that candidate before the portfolio commits to its winner.
    const forceImproveSolver = new RegionalForceImproveSolver({
      nodeWithPortPoints: [this.params.nodeWithPortPoints],
      hdRoutes: routedCandidate,
      fixedHdRoutes,
      preserveTopologyPortAnchors: this.params.preservePhysicalGeometry,
      colorMap: this.params.colorMap,
      totalStepsPerNode: Math.max(12, Math.round(20 * this.params.effort)),
      nodeAssignmentMargin: this.params.obstacleMargin,
      isViaClearanceValid: (routes): boolean =>
        this.validateCandidateRoutes(routes),
    })
    forceImproveSolver.solve()
    if (forceImproveSolver.failed) {
      throw new Error(
        forceImproveSolver.error ?? "Regional force improvement failed",
      )
    }
    const forceImprovedRoutes = forceImproveSolver.getOutput()
    if (!this.validateCandidateRoutes(forceImprovedRoutes)) {
      this.stats.forceImproveCandidateRejectionCount =
        Number(this.stats.forceImproveCandidateRejectionCount ?? 0) + 1
      return false
    }
    const repairSolver = new Pipeline4HighDensityRepairSolver({
      nodeWithPortPoints: [this.params.nodeWithPortPoints],
      hdRoutes: forceImprovedRoutes,
      fixedHdRoutes,
      layerCount: this.params.layerCount,
      allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
      obstacles: this.params.obstacles,
      colorMap: this.params.colorMap,
      repairMargin: this.params.obstacleMargin,
      minimumTraceWidth: this.params.traceWidth,
      minClearance: this.params.minClearance,
      viaCopperClearance: this.params.viaCopperClearance,
      connMap: this.params.connMap,
    })
    repairSolver.solve()
    if (repairSolver.failed) {
      throw new Error(repairSolver.error ?? "Regional repair failed")
    }
    const repairedRoutes = repairSolver.getOutput()
    if (!this.validateCandidateRoutes(repairedRoutes)) {
      this.stats.repairCandidateRejectionCount =
        Number(this.stats.repairCandidateRejectionCount ?? 0) + 1
      return false
    }
    this.forceImproveSolver = forceImproveSolver
    this.repairSolver = repairSolver
    this.validatedRoutes = repairedRoutes
    return true
  }

  override _step(): void {
    this.highDensitySolver.step()
    if (this.highDensitySolver.failed) {
      this.error = this.highDensitySolver.error
      this.failed = true
      return
    }
    if (!this.highDensitySolver.solved) return
    if (!this.validatedRoutes) {
      throw new Error("Regional portfolio solved without a validated candidate")
    }
    this.activeSubSolver = null
    this.solved = true
  }

  getOutput(): HighDensityRoute[] {
    if (this.validatedRoutes) return this.validatedRoutes
    return this.highDensitySolver.routes
  }

  override visualize(): GraphicsObject {
    return (
      this.repairSolver?.visualize() ??
      this.forceImproveSolver?.visualize() ??
      this.highDensitySolver.visualize()
    )
  }
}
