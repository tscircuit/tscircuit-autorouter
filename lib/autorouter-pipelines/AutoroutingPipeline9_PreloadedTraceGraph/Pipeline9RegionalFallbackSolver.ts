import { doBoundsOverlap } from "@tscircuit/math-utils"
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
import { getPipeline9RouteBounds } from "./getPipeline9RouteBounds"
import { materializePipeline9HdRouteVias } from "./materializePipeline9HdRouteVias"
import {
  arePipeline9RoutesOnSameNet,
  doPipeline9RoutesHaveCopperConflict,
  getPipeline9RouteCopperGeometry,
} from "./pipeline9FixedRouteCopper"
import {
  type FixedRouteSection,
  resolveFixedRouteSectionReplacement,
} from "./pipeline9RegionalFallback"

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
  /**
   * Every immutable route of the board. Cleanup can carry a candidate past
   * the node, where `immutableHdRoutes` (the node's own neighbours) no longer
   * covers what it meets.
   */
  boardImmutableHdRoutes?: HighDensityRoute[]
  fixedRouteSectionsByConnectionName?: ReadonlyMap<string, FixedRouteSection>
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
}): boolean =>
  routes.some((route) => {
    if (!movablePreloadedConnectionNames.has(route.connectionName)) {
      return false
    }
    const viaSpans = getPipeline9RouteCopperGeometry(route, {
      layerCount,
      allowBlindAndBuriedVias,
    }).viaSpans
    return viaSpans.some((via) =>
      boardObstacles.some((obstacle) => {
        if (isPipeline9ObstacleConnectedToRoute({ obstacle, route, connMap }))
          return false
        const obstacleZLayers = getObstacleZLayers(obstacle, layerCount)
        if (!obstacleZLayers.some((z) => z >= via.minZ && z <= via.maxZ)) {
          return false
        }
        return (
          getPointToObstacleDistance(via.center, obstacle) <
          via.diameter / 2 + viaToPadClearance
        )
      }),
    )
  })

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

  /** A candidate that left the node must clear the board's immutable copper. */
  private clearsCopperOutsideNode(route: HighDensityRoute): boolean {
    const node = this.params.nodeWithPortPoints
    const leavesNode = route.route.some(
      (point) =>
        Math.abs(point.x - node.center.x) > node.width / 2 + 1e-6 ||
        Math.abs(point.y - node.center.y) > node.height / 2 + 1e-6,
    )
    if (!leavesNode) return true
    // Copper farther apart than this cannot violate clearance.
    const routeBounds = getPipeline9RouteBounds({
      route,
      margin:
        Math.max(this.params.viaDiameter, this.params.traceWidth) +
        this.params.obstacleMargin,
    })
    return !(this.params.boardImmutableHdRoutes ?? []).some((fixedRoute) => {
      const fixedBounds = getPipeline9RouteBounds({
        route: fixedRoute,
        margin: 0,
      })
      return (
        doBoundsOverlap(fixedBounds, routeBounds) &&
        !arePipeline9RoutesOnSameNet(
          { left: route, right: fixedRoute },
          this.params.connMap,
        ) &&
        doPipeline9RoutesHaveCopperConflict({
          left: route,
          right: fixedRoute,
          clearance: this.params.obstacleMargin,
          layerCount: this.params.layerCount,
          allowBlindAndBuriedVias: this.params.allowBlindAndBuriedVias,
        })
      )
    })
  }

  private validateCandidateRoutes(routes: HighDensityRoute[]): boolean {
    if (!routes.every((route) => this.clearsCopperOutsideNode(route))) {
      return false
    }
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

  private normalizeFixedRouteReplacements(
    routes: HighDensityRoute[],
  ): HighDensityRoute[] | null {
    const fixedSections = this.params.fixedRouteSectionsByConnectionName
    if (!fixedSections || fixedSections.size === 0) return routes

    const replacementRoutesByConnectionName = new Map<
      string,
      HighDensityRoute[]
    >()
    for (const route of routes) {
      if (!fixedSections.has(route.connectionName)) continue
      const existing =
        replacementRoutesByConnectionName.get(route.connectionName) ?? []
      existing.push(route)
      replacementRoutesByConnectionName.set(route.connectionName, existing)
    }

    let hasMultipleReplacements = false
    const resolvedByConnectionName = new Map<string, HighDensityRoute>()
    for (const [
      connectionName,
      replacementRoutes,
    ] of replacementRoutesByConnectionName) {
      if (replacementRoutes.length <= 1) continue
      hasMultipleReplacements = true
      const section = fixedSections.get(connectionName)!
      const resolved = resolveFixedRouteSectionReplacement(
        section,
        replacementRoutes,
      )
      if (!resolved) return null
      resolvedByConnectionName.set(connectionName, resolved)
    }
    if (!hasMultipleReplacements) return routes

    const emittedConnections = new Set<string>()
    const normalizedRoutes: HighDensityRoute[] = []
    for (const route of routes) {
      const resolved = resolvedByConnectionName.get(route.connectionName)
      if (!resolved) {
        normalizedRoutes.push(route)
        continue
      }
      if (emittedConnections.has(route.connectionName)) continue
      emittedConnections.add(route.connectionName)
      normalizedRoutes.push(resolved)
    }
    return normalizedRoutes
  }

  private validateCandidateWithCleanup(routes: HighDensityRoute[]): boolean {
    const normalizedCandidate = this.normalizeFixedRouteReplacements(routes)
    if (!normalizedCandidate) return false
    const routedCandidate = materializePipeline9HdRouteVias(normalizedCandidate)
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
