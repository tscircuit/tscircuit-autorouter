import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import Flatbush from "flatbush"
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

type CachedObstacleSpatialIndex = {
  length: number
  lastObstacle: Obstacle | undefined
  index: Flatbush | null
  indexedObstacles: Obstacle[]
  unindexedObstacles: Obstacle[]
}

const obstacleSpatialIndexCache = new WeakMap<
  Obstacle[],
  CachedObstacleSpatialIndex
>()

const getObstacleSpatialIndex = (
  obstacles: Obstacle[],
): CachedObstacleSpatialIndex => {
  const cached = obstacleSpatialIndexCache.get(obstacles)
  if (
    cached &&
    cached.length === obstacles.length &&
    cached.lastObstacle === obstacles[obstacles.length - 1]
  ) {
    return cached
  }
  const indexedObstacles: Obstacle[] = []
  const unindexedObstacles: Obstacle[] = []
  const boxes: number[] = []
  for (let i = 0; i < obstacles.length; i++) {
    const obstacle = obstacles[i]!
    const halfWidth =
      obstacle.shape === "circle"
        ? obstacle.width / 2
        : (() => {
            const radians = ((obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
            const cos = Math.abs(Math.cos(radians))
            const sin = Math.abs(Math.sin(radians))
            return (obstacle.width / 2) * cos + (obstacle.height / 2) * sin
          })()
    const halfHeight =
      obstacle.shape === "circle"
        ? obstacle.width / 2
        : (() => {
            const radians = ((obstacle.ccwRotationDegrees ?? 0) * Math.PI) / 180
            const cos = Math.abs(Math.cos(radians))
            const sin = Math.abs(Math.sin(radians))
            return (obstacle.width / 2) * sin + (obstacle.height / 2) * cos
          })()
    const minX = obstacle.center.x - halfWidth
    const maxX = obstacle.center.x + halfWidth
    const minY = obstacle.center.y - halfHeight
    const maxY = obstacle.center.y + halfHeight
    if (Number.isFinite(minX + minY + maxX + maxY)) {
      indexedObstacles.push(obstacle)
      boxes.push(minX, minY, maxX, maxY)
    } else {
      unindexedObstacles.push(obstacle)
    }
  }
  let index: Flatbush | null = null
  if (indexedObstacles.length > 0) {
    index = new Flatbush(indexedObstacles.length)
    for (let i = 0; i < indexedObstacles.length; i++) {
      const offset = i * 4
      index.add(
        boxes[offset]!,
        boxes[offset + 1]!,
        boxes[offset + 2]!,
        boxes[offset + 3]!,
      )
    }
    index.finish()
  }
  const entry: CachedObstacleSpatialIndex = {
    length: obstacles.length,
    lastObstacle: obstacles[obstacles.length - 1],
    index,
    indexedObstacles,
    unindexedObstacles,
  }
  obstacleSpatialIndexCache.set(obstacles, entry)
  return entry
}

const queryObstaclesInRect = (
  obstacles: Obstacle[],
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): Obstacle[] => {
  if (obstacles.length === 0) return []
  const spatial = getObstacleSpatialIndex(obstacles)
  const results: Obstacle[] = []
  if (spatial.index && Number.isFinite(minX + minY + maxX + maxY)) {
    const ids = spatial.index.search(minX, minY, maxX, maxY)
    if (ids.length > 1) ids.sort((a, b) => a - b)
    for (let i = 0; i < ids.length; i++) {
      results.push(spatial.indexedObstacles[ids[i]!]!)
    }
  } else {
    results.push(...spatial.indexedObstacles)
  }
  if (spatial.unindexedObstacles.length > 0) {
    results.push(...spatial.unindexedObstacles)
  }
  return results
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

const hasPreloadedViaToBoardObstacleConflict = ({
  routes,
  movablePreloadedConnectionNames,
  boardObstacles,
  connMap,
  layerCount,
  viaToPadClearance,
  allowBlindAndBuriedVias,
}: {
  routes: HighDensityRoute[]
  movablePreloadedConnectionNames: ReadonlySet<string>
  boardObstacles: Obstacle[]
  connMap: ConnectivityMap
  layerCount: number
  viaToPadClearance: number
  allowBlindAndBuriedVias?: boolean
}): boolean => {
  if (boardObstacles.length === 0) return false
  return routes.some((route) => {
    if (!movablePreloadedConnectionNames.has(route.connectionName)) {
      return false
    }
    const viaSpans = getPipeline9RouteCopperGeometry(route, {
      layerCount,
      allowBlindAndBuriedVias,
    }).viaSpans
    return viaSpans.some((via) => {
      const clearanceRadius = via.diameter / 2 + viaToPadClearance
      const candidates = queryObstaclesInRect(
        boardObstacles,
        via.center.x - clearanceRadius - 1e-6,
        via.center.y - clearanceRadius - 1e-6,
        via.center.x + clearanceRadius + 1e-6,
        via.center.y + clearanceRadius + 1e-6,
      )
      return candidates.some((obstacle) => {
        if (isPipeline9ObstacleConnectedToRoute({ obstacle, route, connMap }))
          return false
        const obstacleZLayers = getObstacleZLayers(obstacle, layerCount)
        if (!obstacleZLayers.some((z) => z >= via.minZ && z <= via.maxZ)) {
          return false
        }
        return (
          getPointToObstacleDistance(via.center, obstacle) < clearanceRadius
        )
      })
    })
  })
}

/** Runs the regular high-density cleanup pipeline for a B01 fallback region. */
export class Pipeline9RegionalFallbackSolver extends BaseSolver {
  readonly params: Pipeline9RegionalFallbackSolverParams
  readonly highDensitySolver: HighDensitySolver
  forceImproveSolver?: RegionalForceImproveSolver
  repairSolver?: Pipeline4HighDensityRepairSolver
  private validatedRoutes?: HighDensityRoute[]

  constructor(params: Pipeline9RegionalFallbackSolverParams) {
    super()
    this.params = params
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
    for (const route of routes) {
      for (const fixedRoute of this.params.immutableHdRoutes ?? []) {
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
    const {
      boardObstacles,
      movablePreloadedConnectionNames,
      viaToPadClearance,
    } = this.params
    if (
      !boardObstacles ||
      !movablePreloadedConnectionNames ||
      viaToPadClearance === undefined
    ) {
      return true
    }
    const hasViaConflict = hasPreloadedViaToBoardObstacleConflict({
      routes,
      movablePreloadedConnectionNames,
      boardObstacles,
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
    const repairNode = this.params.nodeWithPortPoints
    let repairMinX = repairNode.center.x - repairNode.width / 2
    let repairMaxX = repairNode.center.x + repairNode.width / 2
    let repairMinY = repairNode.center.y - repairNode.height / 2
    let repairMaxY = repairNode.center.y + repairNode.height / 2
    for (const route of forceImprovedRoutes) {
      for (const point of route.route) {
        if (point.x < repairMinX) repairMinX = point.x
        if (point.x > repairMaxX) repairMaxX = point.x
        if (point.y < repairMinY) repairMinY = point.y
        if (point.y > repairMaxY) repairMaxY = point.y
      }
    }
    const repairPadding =
      Math.max(this.params.obstacleMargin, 0.2) +
      Math.max(this.params.traceWidth, this.params.viaDiameter) +
      2
    const localRepairObstacles = queryObstaclesInRect(
      this.params.obstacles,
      repairMinX - repairPadding,
      repairMinY - repairPadding,
      repairMaxX + repairPadding,
      repairMaxY + repairPadding,
    )
    const repairSolver = new Pipeline4HighDensityRepairSolver({
      nodeWithPortPoints: [repairNode],
      hdRoutes: forceImprovedRoutes,
      fixedHdRoutes,
      layerCount: this.params.layerCount,
      allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
      obstacles: localRepairObstacles,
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
