import { createFixedObstacleViolationEvaluator } from "@tscircuit/repair04"
import { doBoundsOverlap } from "@tscircuit/math-utils"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import { HighDensityForceImproveSolver } from "high-density-repair01/lib/HighDensityForceImproveSolver"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import {
  Pipeline9HighDensityForceImproveSampleSolver,
  type Pipeline9HighDensityForceImproveSampleOutput,
} from "./Pipeline9HighDensityForceImproveSampleSolver"
import { getFixedCopperObstacleIndexes } from "./getFixedCopperObstacleIndexes"
import { hasImmutableCopper } from "./hasImmutableCopper"
import { getPipeline9JunctionViaPoints } from "./getPipeline9JunctionViaPoints"
import { getPipeline9PadClearanceDeficit } from "./getPipeline9PadClearanceDeficit"
import { getPipeline9RouteBounds } from "./getPipeline9RouteBounds"

type ForceImproveParams = ConstructorParameters<
  typeof HighDensityForceImproveSolver
>[0] & { inputSrj: SimpleRouteJson }
type ForceImproveConstructorParams = ReturnType<
  HighDensityForceImproveSolver["getConstructorParams"]
>[0] & { inputSrj: SimpleRouteJson }
type ViaClearanceViolationKey = string

export class Pipeline9HighDensityForceImproveSolver extends HighDensityForceImproveSolver {
  private asyncRunning = false
  private completedSample?: Pipeline9HighDensityForceImproveSampleOutput
  private readonly inputSrj: SimpleRouteJson
  private readonly hasImmutableCopper: boolean
  private readonly connMap: ConnectivityMap
  private readonly fixedViaObstacleIndexes: ReadonlySet<number>
  private readonly evaluateFixedObstacles: ReturnType<
    typeof createFixedObstacleViolationEvaluator
  >

  constructor(params: ForceImproveParams) {
    super(params)
    this.inputSrj = params.inputSrj
    this.hasImmutableCopper = hasImmutableCopper(params.inputSrj)
    this.connMap = getConnectivityMapFromSimpleRouteJson(params.inputSrj)
    const representedPadObstacleIndexes = new Set<number>()
    convertToCircuitJson(params.inputSrj, [], {
      originalSrj: params.inputSrj,
      representedPadObstacleIndexes,
    })
    const fixedCopperObstacleIndexes = getFixedCopperObstacleIndexes({
      inputSrj: params.inputSrj,
      representedPadObstacleIndexes,
    })
    this.fixedViaObstacleIndexes = new Set(
      [...fixedCopperObstacleIndexes].filter((obstacleIndex) => {
        const obstacle = params.inputSrj.obstacles[obstacleIndex]!
        return obstacle.shape === "circle" && obstacle.layers.length > 1
      }),
    )
    this.evaluateFixedObstacles = createFixedObstacleViolationEvaluator({
      srj: {
        ...params.inputSrj,
        traces: undefined,
        // The checker represents circular copper as an equal-width oval.
        obstacles: params.inputSrj.obstacles.map((obstacle) =>
          obstacle.shape === "circle"
            ? { ...obstacle, type: "oval" as const, height: obstacle.width }
            : obstacle,
        ),
      },
      routes: params.hdRoutes,
      traceClearance:
        params.inputSrj.minTraceToPadEdgeClearance ??
        params.inputSrj.defaultObstacleMargin ??
        RELAXED_DRC_OPTIONS.traceClearance,
      viaClearance:
        getViaToPadClearance(params.inputSrj) ??
        RELAXED_DRC_OPTIONS.traceClearance,
    })
  }

  override getConstructorParams(): readonly [ForceImproveConstructorParams] {
    return [
      {
        ...super.getConstructorParams()[0],
        inputSrj: this.inputSrj,
      },
    ]
  }

  /**
   * Later repair moves one route at a time, so it cannot move a via where
   * several routes of a net change layer together. On boards with fixed
   * copper, reject when any moved copy of a clear junction via enters pad
   * clearance; on other boards, reject when force improvement splits a clear
   * junction via apart and pushes every split copy into foreign-pad clearance,
   * leaving no clear placement in the pocket for per-route repair to recover.
   */
  private worsensJunctionViaPadClearance(
    originalRoutes: HighDensityRoute[],
    candidateRoutes: HighDensityRoute[],
  ): boolean {
    // The move can pull the routes of a shared via apart, so which vias are
    // shared is read from the routes before the move.
    const junctionPoints = getPipeline9JunctionViaPoints(originalRoutes)
    if (junctionPoints.length === 0) return false
    if (this.hasImmutableCopper) {
      const originalDeficits = this.getJunctionViaPadDeficits(
        originalRoutes,
        originalRoutes,
        junctionPoints,
      )
      const candidateDeficits = this.getJunctionViaPadDeficits(
        originalRoutes,
        candidateRoutes,
        junctionPoints,
      )
      return candidateDeficits.some(
        (deficit, index) =>
          deficit > 1e-9 && (originalDeficits[index] ?? 0) <= 1e-9,
      )
    }

    return junctionPoints.some((junctionPoint) => {
      const distinctConnectionNames = new Set<string>()
      let copyCount = 0
      let firstMovedCopy: { x: number; y: number } | undefined
      let wasSplitApart = false
      let allOriginallyClear = true
      let allCandidatesViolating = true
      for (
        let routeIndex = 0;
        routeIndex < originalRoutes.length;
        routeIndex++
      ) {
        const originalRoute = originalRoutes[routeIndex]!
        const candidateRoute = candidateRoutes[routeIndex]
        for (
          let pointIndex = 0;
          pointIndex < originalRoute.route.length - 1;
          pointIndex++
        ) {
          const originalStart = originalRoute.route[pointIndex]!
          const originalEnd = originalRoute.route[pointIndex + 1]!
          if (originalStart.z === originalEnd.z) continue
          if (
            Math.abs(junctionPoint.x - originalStart.x) >= 1e-6 ||
            Math.abs(junctionPoint.y - originalStart.y) >= 1e-6
          ) {
            continue
          }
          distinctConnectionNames.add(originalRoute.connectionName)
          copyCount += 1
          const originalDeficit = this.getPadClearanceDeficit({
            ...originalRoute,
            route: [originalStart, originalEnd],
          })
          if (originalDeficit > 1e-9) {
            allOriginallyClear = false
            break
          }
          const start = candidateRoute?.route[pointIndex]
          const end = candidateRoute?.route[pointIndex + 1]
          if (start && end && start.z !== end.z) {
            if (!firstMovedCopy) {
              firstMovedCopy = { x: start.x, y: start.y }
            } else if (
              Math.abs(start.x - firstMovedCopy.x) > 1e-6 ||
              Math.abs(start.y - firstMovedCopy.y) > 1e-6
            ) {
              wasSplitApart = true
            }
          }
          const candidateDeficit =
            candidateRoute && start && end && start.z !== end.z
              ? this.getPadClearanceDeficit({
                  ...candidateRoute,
                  route: [start, end],
                })
              : 0
          if (candidateDeficit <= 1e-9) {
            allCandidatesViolating = false
          }
        }
        if (!allOriginallyClear) break
      }
      return (
        copyCount >= 2 &&
        distinctConnectionNames.size >= 2 &&
        wasSplitApart &&
        allOriginallyClear &&
        allCandidatesViolating
      )
    })
  }

  /**
   * The pad clearance deficit of each layer change in the moved routes, in
   * route order; zero where the layer change was not a shared via before
   * the move.
   */
  private getJunctionViaPadDeficits(
    originalRoutes: HighDensityRoute[],
    movedRoutes: HighDensityRoute[],
    junctionPoints: { x: number; y: number }[],
  ): number[] {
    return originalRoutes.flatMap((originalRoute, routeIndex) =>
      originalRoute.route.flatMap((originalStart, pointIndex) => {
        const originalEnd = originalRoute.route[pointIndex + 1]
        if (!originalEnd || originalStart.z === originalEnd.z) return []
        const isJunction = junctionPoints.some(
          (point) =>
            Math.abs(point.x - originalStart.x) < 1e-6 &&
            Math.abs(point.y - originalStart.y) < 1e-6,
        )
        if (!isJunction) return [0]
        const movedRoute = movedRoutes[routeIndex]
        const start = movedRoute?.route[pointIndex]
        const end = movedRoute?.route[pointIndex + 1]
        if (!movedRoute || !start || !end || start.z === end.z) return [0]
        return [
          this.getPadClearanceDeficit({ ...movedRoute, route: [start, end] }),
        ]
      }),
    )
  }

  /** How far (mm) the route reaches into the clearance of nearby pads. */
  private getPadClearanceDeficit(route: HighDensityRoute): number {
    const traceClearance =
      this.inputSrj.minTraceToPadEdgeClearance ??
      this.inputSrj.defaultObstacleMargin ??
      RELAXED_DRC_OPTIONS.traceClearance
    const viaToPadClearance = this.hasImmutableCopper
      ? (getViaToPadClearance(this.inputSrj) ?? traceClearance)
      : (this.inputSrj.minViaEdgeToPadEdgeClearance ??
        this.inputSrj.minTraceToPadEdgeClearance ??
        RELAXED_DRC_OPTIONS.traceClearance)
    const routeBounds = getPipeline9RouteBounds({
      route,
      margin: route.viaDiameter + Math.max(traceClearance, viaToPadClearance),
    })
    return getPipeline9PadClearanceDeficit({
      route,
      // A pad of any rotation stays inside this square around its centre.
      obstacles: this.inputSrj.obstacles.filter(
        (obstacle) =>
          (this.hasImmutableCopper ||
            (obstacle.connectedTo.length > 0 &&
              !obstacle.isCopperPour &&
              !obstacle.isNonPlatedHole)) &&
          doBoundsOverlap(
            {
              minX:
                obstacle.center.x - obstacle.width / 2 - obstacle.height / 2,
              maxX:
                obstacle.center.x + obstacle.width / 2 + obstacle.height / 2,
              minY:
                obstacle.center.y - obstacle.width / 2 - obstacle.height / 2,
              maxY:
                obstacle.center.y + obstacle.width / 2 + obstacle.height / 2,
            },
            routeBounds,
          ),
      ),
      connMap: this.connMap,
      traceClearance,
      viaToPadClearance,
      layerCount: this.inputSrj.layerCount,
      allowBlindAndBuriedVias: this.inputSrj.allowBlindAndBuriedVias === true,
    })
  }

  /** True when the candidate moves a via closer to a fixed via than before. */
  private worsensFixedViaClearance(
    originalRoutes: HighDensityRoute[],
    candidateRoutes: HighDensityRoute[],
  ): boolean {
    if (this.fixedViaObstacleIndexes.size === 0) return false
    // Leave existing via conflicts to repair without worsening their clearance.
    const originalSeverityByKey = new Map<ViaClearanceViolationKey, number>(
      this.evaluateFixedObstacles(originalRoutes)
        .filter(
          (violation) =>
            violation.kind === "via" &&
            this.fixedViaObstacleIndexes.has(violation.obstacleIndex),
        )
        .map((violation) => [violation.key, violation.severity]),
    )
    return this.evaluateFixedObstacles(candidateRoutes).some(
      (violation) =>
        violation.kind === "via" &&
        this.fixedViaObstacleIndexes.has(violation.obstacleIndex) &&
        violation.severity > (originalSeverityByKey.get(violation.key) ?? 0),
    )
  }

  private validateImprovedSample(routeIndexes: number[]): void {
    const originalRoutes = routeIndexes.map(
      (routeIndex) => this.originalHdRoutes[routeIndex],
    )
    const candidateRoutes = routeIndexes.map((routeIndex) => {
      const route = this.improvedRoutesByIndex.get(routeIndex)
      if (!route) throw new Error("Force improvement lost a node's candidate")
      return route
    })
    if (
      !this.worsensFixedViaClearance(originalRoutes, candidateRoutes) &&
      !this.worsensJunctionViaPadClearance(originalRoutes, candidateRoutes)
    ) {
      return
    }
    // A node's routes move together; accepting only some can introduce peer shorts.
    for (const routeIndex of routeIndexes) {
      this.improvedRoutesByIndex.delete(routeIndex)
    }
    this.stats.improvedRouteCount = this.improvedRoutesByIndex.size
  }

  async solveAsync(
    runtime?: SolverRuntimeExecutor,
    stopAtIteration = Infinity,
  ): Promise<void> {
    if (this.asyncRunning)
      throw new Error(
        "High-density force improvement solveAsync is already running",
      )
    if (this.solved || this.failed || this.iterations >= stopAtIteration) return
    const startTime = performance.now()
    this.asyncRunning = true
    try {
      if (runtime === undefined) {
        this.solveUntilIteration(stopAtIteration)
        return
      }
      // A node consumes one native step; leave the exhaustion step to the host.
      const parallelSampleCount = Math.max(
        0,
        Math.floor(
          Math.min(this.MAX_ITERATIONS, stopAtIteration) - this.iterations,
        ),
      )
      const pending = this.sampleEntries
        .slice(
          this.activeSampleIndex,
          this.activeSampleIndex + parallelSampleCount,
        )
        .map((entry) =>
          runtime
            .executeAsync(Pipeline9HighDensityForceImproveSampleSolver, {
              nodeWithPortPoints: [entry.node],
              fixedHdRoutes: this.getFixedRoutesForNode(entry.node),
              hdRoutes: entry.routeIndexes.map(
                (routeIndex) => this.originalHdRoutes[routeIndex],
              ),
              totalStepsPerNode: this.totalStepsPerNode,
              nodeAssignmentMargin: this.nodeAssignmentMargin,
              preserveTopologyPortAnchors: this.preserveTopologyPortAnchors,
              colorMap: Object.fromEntries(
                entry.routeIndexes.map((routeIndex) => {
                  const name = this.originalHdRoutes[routeIndex].connectionName
                  return [name, this.colorMap[name]]
                }),
              ),
            })
            .then(
              (result) => ({ type: "result" as const, result }),
              (error: unknown) => ({ type: "error" as const, error }),
            ),
        )
      for (const promise of pending) {
        if (
          this.solved ||
          this.failed ||
          this.iterations >= Math.min(this.MAX_ITERATIONS, stopAtIteration)
        ) {
          break
        }
        const outcome = await promise
        if (outcome.type === "error") throw outcome.error
        this.completedSample = outcome.result
        this.step()
      }
      this.solveUntilIteration(stopAtIteration)
    } catch (error) {
      this.failed = true
      this.error = `High-density force improvement runtime error: ${error}`
      throw error
    } finally {
      this.completedSample = undefined
      this.asyncRunning = false
      this.timeToSolve = performance.now() - startTime
    }
  }

  private solveUntilIteration(stopAtIteration: number): void {
    while (!this.solved && !this.failed && this.iterations < stopAtIteration) {
      this.step()
    }
  }

  override _step(): void {
    const result = this.completedSample
    if (!result) {
      const entry = this.sampleEntries[this.activeSampleIndex]
      super._step()
      if (entry) this.validateImprovedSample(entry.routeIndexes)
      return
    }
    this.completedSample = undefined
    const entry = this.sampleEntries[this.activeSampleIndex]
    if (!entry || result.routes.length !== entry.routeIndexes.length) {
      throw new Error("Force-improve result does not match the current node")
    }
    for (const [index, routeIndex] of entry.routeIndexes.entries()) {
      this.improvedRoutesByIndex.set(routeIndex, result.routes[index])
    }
    this.validateImprovedSample(entry.routeIndexes)
    this.latestVisualization = result.latestVisualization
    this.activeSampleIndex += 1
    this.stats = {
      nodeAssignmentMargin: this.nodeAssignmentMargin,
      sampleCount: this.sampleEntries.length,
      improvedNodeCount: this.activeSampleIndex,
      improvedRouteCount: this.improvedRoutesByIndex.size,
      totalStepsPerNode: this.totalStepsPerNode,
    }
    if (this.activeSampleIndex >= this.sampleEntries.length) this.solved = true
  }
}
