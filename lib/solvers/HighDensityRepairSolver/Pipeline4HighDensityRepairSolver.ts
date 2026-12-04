import type { ReservedRoutingTerminal } from "../HyperHighDensitySolver/createIntraNodeSegmentValidator"
import { isExistingMultilayerObstacle } from "lib/utils/isExistingMultilayerObstacle"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import type { GraphicsObject } from "graphics-debug"
import { HighDensityRepairSolver } from "high-density-repair02"
import type {
  DatasetSample,
  HdRoute as RepairHdRoute,
  HdRouteVia as RepairVia,
} from "high-density-repair02"
import { FlatbushIndex } from "lib/data-structures/FlatbushIndex"
import { ObstacleSpatialHashIndex } from "lib/data-structures/ObstacleTree"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { BaseSolver } from "../BaseSolver"
import { safeTransparentize } from "../colors"
import { isObstacleConnectedToRoute } from "../TraceWidthSolver/isObstacleConnectedToRoute"
import { createObjectsWithZLayers } from "lib/utils/createObjectsWithZLayers"
import { getConnectedPadSides } from "./getConnectedPadSides"
import {
  Pipeline4HighDensityRepairSampleSolver,
  type Pipeline4HighDensityRepairSampleOutput,
} from "./Pipeline4HighDensityRepairSampleSolver"

type RepairSampleEntry = {
  node: NodeWithPortPoints
  routeIndexes: number[]
  sample: DatasetSample
}

const DEFAULT_REPAIR_MARGIN = 0.2

const doesRectOverlap = (
  a: { minX: number; maxX: number; minY: number; maxY: number },
  b: { minX: number; maxX: number; minY: number; maxY: number },
) =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY

const getNodeBounds = (node: NodeWithPortPoints, margin = 0) => ({
  minX: node.center.x - node.width / 2 - margin,
  maxX: node.center.x + node.width / 2 + margin,
  minY: node.center.y - node.height / 2 - margin,
  maxY: node.center.y + node.height / 2 + margin,
})

const getObstacleBounds = (obstacle: Obstacle) => ({
  minX: obstacle.center.x - obstacle.width / 2,
  maxX: obstacle.center.x + obstacle.width / 2,
  minY: obstacle.center.y - obstacle.height / 2,
  maxY: obstacle.center.y + obstacle.height / 2,
})

const isPointInsideNode = (
  point: { x: number; y: number },
  node: NodeWithPortPoints,
  margin = 0,
) => {
  const bounds = getNodeBounds(node, margin)
  return (
    point.x >= bounds.minX &&
    point.x <= bounds.maxX &&
    point.y >= bounds.minY &&
    point.y <= bounds.maxY
  )
}

const isPointInsideObstacle = (
  point: { x: number; y: number },
  obstacle: Obstacle,
) => {
  // Repair01 caches route coordinates rounded to 0.001 mm.
  const tolerance = 0.001
  const halfWidth = obstacle.width / 2
  const halfHeight = obstacle.height / 2

  return (
    Math.abs(point.x - obstacle.center.x) <= halfWidth + tolerance &&
    Math.abs(point.y - obstacle.center.y) <= halfHeight + tolerance
  )
}

const isSameNetMultilayerObstacleRoute = (
  route: HighDensityRoute,
  obstacles: Obstacle[],
  connMap?: ConnectivityMap,
) =>
  route.route.length > 0 &&
  obstacles.some(
    (obstacle) =>
      isExistingMultilayerObstacle(obstacle) &&
      route.route.every((point) => isPointInsideObstacle(point, obstacle)) &&
      isObstacleConnectedToRoute(obstacle, route, connMap),
  )

const findNodeIndexForRoute = (
  route: HighDensityRoute,
  nodes: NodeWithPortPoints[],
  margin: number,
): number => {
  if (route.regionId) {
    const regionNodeIndex = nodes.findIndex(
      (node) => node.capacityMeshNodeId === route.regionId,
    )
    if (regionNodeIndex !== -1) return regionNodeIndex
  }

  const routePoints = route.route.map(({ x, y }) => ({ x, y }))
  const viaPoints = route.vias.map(({ x, y }) => ({ x, y }))
  const points = [...routePoints, ...viaPoints]

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (points.every((point) => isPointInsideNode(point, node, margin))) {
      return i
    }
  }

  return -1
}

const toRepairRoute = ({
  route,
  connMap,
  minimumTraceWidth,
  viaLayerSpan,
}: {
  route: HighDensityRoute
  connMap?: ConnectivityMap
  minimumTraceWidth?: number
  viaLayerSpan: Pick<RepairVia, "minZ" | "maxZ">
}): RepairHdRoute => ({
  capacityMeshNodeId: route.regionId,
  connectionName: route.connectionName,
  rootConnectionName:
    connMap?.getNetConnectedToId(route.connectionName) ??
    route.rootConnectionName,
  route: route.route.map((point) => ({
    x: point.x,
    y: point.y,
    z: point.z,
  })),
  // Some HD solvers emit widths below the board rule; do not validate
  // clearance against copper that will be widened downstream.
  traceThickness: Math.max(
    route.traceThickness,
    minimumTraceWidth ?? route.traceThickness,
  ),
  vias: route.vias.map((via) => ({
    ...viaLayerSpan,
    x: via.x,
    y: via.y,
    diameter: route.viaDiameter,
  })),
  viaDiameter: route.viaDiameter,
})

const fromRepairRoute = (
  route: RepairHdRoute,
  fallbackRoute: HighDensityRoute,
): HighDensityRoute => ({
  connectionName: route.connectionName ?? fallbackRoute.connectionName,
  rootConnectionName: fallbackRoute.rootConnectionName,
  ...(fallbackRoute.startPcbPortId
    ? { startPcbPortId: fallbackRoute.startPcbPortId }
    : {}),
  ...(fallbackRoute.endPcbPortId
    ? { endPcbPortId: fallbackRoute.endPcbPortId }
    : {}),
  regionId: route.capacityMeshNodeId ?? fallbackRoute.regionId,
  traceThickness: fallbackRoute.traceThickness,
  viaDiameter: route.viaDiameter ?? fallbackRoute.viaDiameter,
  route:
    route.route?.map((point) => ({
      x: point.x,
      y: point.y,
      z: point.z ?? 0,
    })) ?? fallbackRoute.route,
  vias:
    route.vias?.map((via) => ({
      x: via.x,
      y: via.y,
    })) ?? fallbackRoute.vias,
  jumpers: fallbackRoute.jumpers,
})

const getAdjacentObstacles = (
  node: NodeWithPortPoints,
  obstacleSHI: ObstacleSpatialHashIndex,
  margin: number,
  routes: HighDensityRoute[],
  connMap?: ConnectivityMap,
) => {
  const expandedNodeBounds = getNodeBounds(node, margin)

  return obstacleSHI
    .search(expandedNodeBounds)
    .filter((obstacle) =>
      doesRectOverlap(expandedNodeBounds, getObstacleBounds(obstacle)),
    )
    .filter(
      (obstacle) =>
        !connMap ||
        !routes.some((route) =>
          isObstacleConnectedToRoute(obstacle, route, connMap),
        ),
    )
    .map((obstacle) => ({
      type: obstacle.type,
      center: obstacle.center,
      width: obstacle.width,
      height: obstacle.height,
    }))
}

export class Pipeline4HighDensityRepairSolver extends BaseSolver {
  readonly repairMargin: number
  readonly minimumTraceWidth?: number
  readonly minClearance?: number
  readonly viaCopperClearance?: number
  readonly layerCount?: number
  readonly allowBlindAndBuriedVias?: boolean
  readonly sampleEntries: RepairSampleEntry[]
  readonly originalHdRoutes: HighDensityRoute[]
  readonly originalNodeWithPortPoints: NodeWithPortPoints[]
  readonly originalObstacles: Obstacle[]
  readonly obstacleSHI: ObstacleSpatialHashIndex
  readonly colorMap: Record<string, string>
  readonly connMap?: ConnectivityMap

  repairedRoutesByIndex = new Map<number, HighDensityRoute>()
  activeSampleIndex = 0
  override activeSubSolver: HighDensityRepairSolver | null = null
  latestVisualization: GraphicsObject = {}
  private asyncRunning = false

  constructor(params: {
    nodeWithPortPoints: NodeWithPortPoints[]
    hdRoutes: HighDensityRoute[]
    fixedHdRoutes?: HighDensityRoute[]
    reservedTerminals?: readonly ReservedRoutingTerminal[]
    obstacles: Obstacle[]
    repairMargin?: number
    minimumTraceWidth?: number
    minClearance?: number
    viaCopperClearance?: number
    layerCount?: number
    allowBlindAndBuriedVias?: boolean
    colorMap?: Record<string, string>
    connMap?: ConnectivityMap
  }) {
    super()
    this.repairMargin = params.repairMargin ?? DEFAULT_REPAIR_MARGIN
    this.minimumTraceWidth = params.minimumTraceWidth
    this.minClearance = params.minClearance
    this.viaCopperClearance = params.viaCopperClearance
    this.layerCount = params.layerCount
    this.allowBlindAndBuriedVias = params.allowBlindAndBuriedVias
    this.originalHdRoutes = params.hdRoutes
    this.originalNodeWithPortPoints = params.nodeWithPortPoints
    this.originalObstacles = params.obstacles
    this.obstacleSHI = new ObstacleSpatialHashIndex(
      "flatbush",
      this.originalObstacles,
    )
    this.colorMap = params.colorMap ?? {}
    this.connMap = params.connMap

    const routeIndexesByNode = new Map<number, number[]>()
    for (let i = 0; i < params.hdRoutes.length; i++) {
      if (
        isSameNetMultilayerObstacleRoute(
          params.hdRoutes[i],
          params.obstacles,
          params.connMap,
        )
      ) {
        continue
      }
      const nodeIndex = findNodeIndexForRoute(
        params.hdRoutes[i],
        params.nodeWithPortPoints,
        this.repairMargin,
      )
      if (nodeIndex === -1) continue
      const routeIndexes = routeIndexesByNode.get(nodeIndex) ?? []
      routeIndexes.push(i)
      routeIndexesByNode.set(nodeIndex, routeIndexes)
    }

    const layeredObstacles = createObjectsWithZLayers(
      params.obstacles,
      params.layerCount ??
        Math.max(
          2,
          ...params.nodeWithPortPoints.flatMap(
            (node) => node.availableZ?.map((z) => z + 1) ?? [],
          ),
        ),
    )
    const viaLayerSpan: Pick<RepairVia, "minZ" | "maxZ"> = {}
    if (
      params.layerCount !== undefined &&
      params.allowBlindAndBuriedVias !== true
    ) {
      viaLayerSpan.minZ = 0
      viaLayerSpan.maxZ = params.layerCount - 1
    }
    const contextRoutes = [...params.hdRoutes, ...(params.fixedHdRoutes ?? [])]
    const repairRoutes = contextRoutes.map((route) =>
      toRepairRoute({
        route,
        connMap: params.connMap,
        minimumTraceWidth: params.minimumTraceWidth,
        viaLayerSpan,
      }),
    )
    const routeIndex = new FlatbushIndex<{ routeIndex: number }>(
      contextRoutes.length,
    )
    for (const [index, route] of contextRoutes.entries()) {
      const points = [...route.route, ...route.vias]
      if (points.length === 0) {
        throw new Error(
          `High density repair route "${route.connectionName}" has no points`,
        )
      }
      const radius =
        Math.max(repairRoutes[index].traceThickness!, route.viaDiameter) / 2
      routeIndex.insert(
        { routeIndex: index },
        Math.min(...points.map((point) => point.x)) - radius,
        Math.min(...points.map((point) => point.y)) - radius,
        Math.max(...points.map((point) => point.x)) + radius,
        Math.max(...points.map((point) => point.y)) + radius,
      )
    }
    if (contextRoutes.length > 0) routeIndex.finish()
    const fixedCopperClearance =
      this.viaCopperClearance !== undefined &&
      this.viaCopperClearance > (this.minClearance ?? 0.1)
        ? Math.max(0.1, this.viaCopperClearance)
        : 0.1
    const sampleEntries = Array.from(routeIndexesByNode.entries()).map(
      ([nodeIndex, routeIndexes]) => {
        const node = params.nodeWithPortPoints[nodeIndex]
        const copperRadius = Math.max(
          ...routeIndexes.map(
            (index) =>
              Math.max(
                repairRoutes[index].traceThickness!,
                params.hdRoutes[index].viaDiameter,
              ) / 2,
          ),
        )
        const bounds = getNodeBounds(
          node,
          Math.max(this.repairMargin, copperRadius + fixedCopperClearance),
        )
        const ownedIndexes = new Set(routeIndexes)
        return {
          node,
          routeIndexes,
          sample: {
            minClearance: params.minClearance,
            viaCopperClearance: params.viaCopperClearance,
            nodeWithPortPoints: {
              capacityMeshNodeId: node.capacityMeshNodeId,
              center: node.center,
              width: node.width,
              height: node.height,
              portPoints: node.portPoints.map((portPoint) => ({
                x: portPoint.x,
                y: portPoint.y,
                z: portPoint.z,
                connectionName: portPoint.connectionName,
                portPointId: portPoint.portPointId,
                prevPortPointId: portPoint.prevPortPointId,
                nextPortPointId: portPoint.nextPortPointId,
              })),
            },
            nodeHdRoutes: routeIndexes.map((routeIndex) => ({
              ...repairRoutes[routeIndex],
              ...(params.connMap
                ? {
                    connectedPadSides: getConnectedPadSides(
                      node,
                      params.hdRoutes[routeIndex],
                      layeredObstacles,
                      params.connMap,
                    ),
                  }
                : {}),
            })),
            fixedHdRoutes: routeIndex
              .search(bounds.minX, bounds.minY, bounds.maxX, bounds.maxY)
              .filter(({ routeIndex }) => !ownedIndexes.has(routeIndex))
              .map(({ routeIndex }) => repairRoutes[routeIndex]),
            clearanceObstacles: [
              ...layeredObstacles
                .filter((obstacle) =>
                  doesRectOverlap(bounds, getObstacleBounds(obstacle)),
                )
                .map((obstacle) => ({
                  type: obstacle.type,
                  shape: obstacle.shape,
                  center: obstacle.center,
                  width: obstacle.width,
                  height: obstacle.height,
                  zLayers: obstacle.__zLayers,
                  connectedTo: [
                    ...new Set(
                      obstacle.connectedTo.flatMap((id) => {
                        const net = params.connMap?.getNetConnectedToId(id)
                        // Imported aliases can name an unrelated canonical net.
                        return net ? [net] : [id]
                      }),
                    ),
                  ],
                })),
              ...(params.reservedTerminals ?? [])
                .filter(
                  (terminal) =>
                    terminal.x + terminal.traceThickness / 2 >= bounds.minX &&
                    terminal.x - terminal.traceThickness / 2 <= bounds.maxX &&
                    terminal.y + terminal.traceThickness / 2 >= bounds.minY &&
                    terminal.y - terminal.traceThickness / 2 <= bounds.maxY,
                )
                .map((terminal) => ({
                  type: "routing_terminal",
                  shape: "circle" as const,
                  center: { x: terminal.x, y: terminal.y },
                  width: terminal.traceThickness,
                  height: terminal.traceThickness,
                  zLayers: [terminal.z],
                  connectedTo: [
                    params.connMap?.getNetConnectedToId(
                      terminal.connectionName,
                    ) ??
                      terminal.rootConnectionName ??
                      terminal.connectionName,
                  ],
                })),
            ],
            adjacentObstacles: getAdjacentObstacles(
              node,
              this.obstacleSHI,
              this.repairMargin,
              routeIndexes.map((routeIndex) => params.hdRoutes[routeIndex]),
              params.connMap,
            ),
          },
        }
      },
    )
    this.sampleEntries = sampleEntries

    this.MAX_ITERATIONS = Math.max(this.sampleEntries.length * 1_000, 100_000)
    this.stats = {
      sampleCount: this.sampleEntries.length,
      repairedNodeCount: 0,
      repairedRouteCount: 0,
    }
  }

  override getSolverName(): string {
    return "Pipeline4HighDensityRepairSolver"
  }

  async solveAsync(
    runtime?: SolverRuntimeExecutor,
    stopAtIteration = Infinity,
  ): Promise<void> {
    if (this.asyncRunning)
      throw new Error("High-density repair solveAsync is already running")
    if (this.solved || this.failed || this.iterations >= stopAtIteration) return
    const startTime = performance.now()
    try {
      if (runtime === undefined) {
        if (stopAtIteration === Infinity) this.solve()
        else this.solveUntilIteration(stopAtIteration)
        return
      }
      // Finish an existing serial prefix before dispatching independent samples.
      while (
        this.activeSubSolver &&
        !this.solved &&
        !this.failed &&
        this.iterations < stopAtIteration
      )
        this.step()
      if (this.solved || this.failed || this.iterations >= stopAtIteration)
        return
      this.asyncRunning = true
      const parallelSampleCount = Math.max(
        0,
        Math.floor(
          (Math.min(this.MAX_ITERATIONS, stopAtIteration) - this.iterations) /
            2,
        ),
      )
      const pending = this.sampleEntries
        .slice(
          this.activeSampleIndex,
          this.activeSampleIndex + parallelSampleCount,
        )
        .map((entry) =>
          runtime
            .executeAsync(Pipeline4HighDensityRepairSampleSolver, {
              sample: entry.sample,
              margin: this.repairMargin,
            })
            .then(
              (result) => ({ type: "result" as const, result }),
              (error: unknown) => ({ type: "error" as const, error }),
            ),
        )
      for (const promise of pending) {
        // A serial sample uses one construction step and one repair step.
        if (
          this.iterations + 2 >
          Math.min(this.MAX_ITERATIONS, stopAtIteration)
        ) {
          this.asyncRunning = false
          this.solveUntilIteration(stopAtIteration)
          return
        }
        const outcome = await promise
        if (outcome.type === "error") throw outcome.error
        this.consumeRepairSample(outcome.result)
        this.iterations += 2
      }
      this.asyncRunning = false
      this.solveUntilIteration(stopAtIteration)
    } catch (error) {
      this.failed = true
      this.error = `High-density repair runtime error: ${error}`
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

  private consumeRepairSample(
    result: Pipeline4HighDensityRepairSampleOutput,
  ): void {
    const sampleEntry = this.sampleEntries[this.activeSampleIndex]
    if (!sampleEntry) throw new Error("Node repair sample is missing")
    const clearanceStats = {
      nodeClearanceInitialConflictCount:
        Number(this.stats.nodeClearanceInitialConflictCount ?? 0) +
        Number(result.clearanceStats?.nodeClearanceInitialConflictCount ?? 0),
      nodeClearanceFinalConflictCount:
        Number(this.stats.nodeClearanceFinalConflictCount ?? 0) +
        Number(result.clearanceStats?.nodeClearanceFinalConflictCount ?? 0),
      nodeClearanceCandidateCount:
        Number(this.stats.nodeClearanceCandidateCount ?? 0) +
        Number(result.clearanceStats?.nodeClearanceCandidateCount ?? 0),
    }
    for (let i = 0; i < sampleEntry.routeIndexes.length; i++) {
      const routeIndex = sampleEntry.routeIndexes[i]
      const fallbackRoute = this.originalHdRoutes[routeIndex]
      const repairedRoute = result.repairedRoutes[i]
      this.repairedRoutesByIndex.set(
        routeIndex,
        repairedRoute
          ? fromRepairRoute(repairedRoute, fallbackRoute)
          : fallbackRoute,
      )
    }
    this.activeSubSolver = null
    this.activeSampleIndex += 1
    this.stats = {
      ...clearanceStats,
      sampleCount: this.sampleEntries.length,
      repairedNodeCount: this.activeSampleIndex,
      repairedRouteCount: this.repairedRoutesByIndex.size,
    }
    if (this.activeSampleIndex >= this.sampleEntries.length) this.solved = true
  }

  override getConstructorParams() {
    return [
      {
        nodeWithPortPoints: this.sampleEntries.map((entry) => entry.node),
        hdRoutes: this.originalHdRoutes,
        obstacles: this.originalObstacles,
        repairMargin: this.repairMargin,
        minimumTraceWidth: this.minimumTraceWidth,
        minClearance: this.minClearance,
        viaCopperClearance: this.viaCopperClearance,
        layerCount: this.layerCount,
        allowBlindAndBuriedVias: this.allowBlindAndBuriedVias,
        colorMap: this.colorMap,
        connMap: this.connMap,
      },
    ] as const
  }

  override _step() {
    const sampleEntry = this.sampleEntries[this.activeSampleIndex]

    if (!sampleEntry) {
      this.solved = true
      return
    }

    if (this.activeSubSolver) {
      this.activeSubSolver.step()
      this.latestVisualization = this.activeSubSolver.visualize()

      if (this.activeSubSolver.failed) {
        this.failed = true
        this.error =
          this.activeSubSolver.error ??
          `High density repair failed for node ${sampleEntry.node.capacityMeshNodeId}`
        this.activeSubSolver = null
        return
      }

      if (!this.activeSubSolver.solved) {
        return
      }

      this.consumeRepairSample({
        repairedRoutes: this.activeSubSolver.getOutput().repairedRoutes,
        clearanceStats: {
          nodeClearanceInitialConflictCount:
            this.activeSubSolver.stats.nodeClearanceInitialConflictCount,
          nodeClearanceFinalConflictCount:
            this.activeSubSolver.stats.nodeClearanceFinalConflictCount,
          nodeClearanceCandidateCount:
            this.activeSubSolver.stats.nodeClearanceCandidateCount,
        },
      })
      return
    }

    this.activeSubSolver = new HighDensityRepairSolver({
      // Boundary proximity alone is not a copper-clearance violation.
      repairBoundaryDiagonals: false,
      sample: sampleEntry.sample,
      margin: this.repairMargin,
    })
    this.latestVisualization = this.activeSubSolver.visualize()
  }

  getOutput(): HighDensityRoute[] {
    return this.originalHdRoutes.map(
      (route, index) => this.repairedRoutesByIndex.get(index) ?? route,
    )
  }

  override visualize(): GraphicsObject {
    if (this.activeSubSolver) {
      return this.activeSubSolver.visualize()
    }

    if (!this.solved) {
      return this.latestVisualization
    }

    const lines: NonNullable<GraphicsObject["lines"]> = []
    const circles: NonNullable<GraphicsObject["circles"]> = []
    for (const route of this.getOutput()) {
      const strokeColor = this.colorMap[route.connectionName] ?? "#0ea5e9"
      for (let i = 0; i < route.route.length - 1; i++) {
        const start = route.route[i]
        const end = route.route[i + 1]
        if (start.z !== end.z) continue
        lines.push({
          points: [
            { x: start.x, y: start.y },
            { x: end.x, y: end.y },
          ],
          strokeColor:
            start.z === 0 ? strokeColor : safeTransparentize(strokeColor, 0.5),
          strokeWidth: route.traceThickness,
          layer: `z${start.z}`,
          strokeDash: start.z !== 0 ? [0.1, 0.3] : undefined,
        })
      }
      for (const via of route.vias) {
        circles.push({
          center: { x: via.x, y: via.y },
          radius: route.viaDiameter / 2,
          stroke: strokeColor,
          fill: "rgba(14,165,233,0.12)",
        })
      }
    }

    return {
      title: "Pipeline4 High Density Repair",
      lines,
      circles,
    }
  }
}
