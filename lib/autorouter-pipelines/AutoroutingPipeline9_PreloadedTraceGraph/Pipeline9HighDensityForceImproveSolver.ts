import { createFixedObstacleViolationEvaluator } from "@tscircuit/repair04"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import { HighDensityForceImproveSolver } from "high-density-repair01/lib/HighDensityForceImproveSolver"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import {
  Pipeline9HighDensityForceImproveSampleSolver,
  type Pipeline9HighDensityForceImproveSampleOutput,
} from "./Pipeline9HighDensityForceImproveSampleSolver"
import {
  createForceImproveViaPadValidator,
  type ForceImproveViaPadResolver,
} from "./createForceImproveViaPadValidator"
import { getFixedCopperObstacleIndexes } from "./getFixedCopperObstacleIndexes"

type ForceImproveParams = ConstructorParameters<
  typeof HighDensityForceImproveSolver
>[0] & { inputSrj: SimpleRouteJson }
type ForceImproveConstructorParams = ReturnType<
  HighDensityForceImproveSolver["getConstructorParams"]
>[0] & { inputSrj: SimpleRouteJson }
type ViaClearanceViolationKey = string
type FixedEvaluatorObstacle = Parameters<
  typeof createFixedObstacleViolationEvaluator
>[0]["srj"]["obstacles"][number]
type SampleWorkerOutcome =
  | { type: "result"; result: Pipeline9HighDensityForceImproveSampleOutput }
  | { type: "error"; error: unknown }

const normalizeFixedObstacleShape = (
  obstacle: Obstacle,
): FixedEvaluatorObstacle => {
  // The checker represents circular copper as an equal-width oval.
  if (obstacle.shape === "circle") {
    return { ...obstacle, type: "oval" as const, height: obstacle.width }
  }
  return obstacle
}

const resolveFixedTraceClearance = (inputSrj: SimpleRouteJson): number => {
  if (inputSrj.minTraceToPadEdgeClearance !== undefined) {
    return inputSrj.minTraceToPadEdgeClearance
  }
  if (inputSrj.defaultObstacleMargin !== undefined) {
    return inputSrj.defaultObstacleMargin
  }
  return RELAXED_DRC_OPTIONS.traceClearance
}

const resolveFixedViaClearance = (inputSrj: SimpleRouteJson): number => {
  const viaClearance = getViaToPadClearance(inputSrj)
  if (viaClearance !== undefined) {
    return viaClearance
  }
  return RELAXED_DRC_OPTIONS.traceClearance
}

const selectFixedViaObstacleIndexes = (
  inputSrj: SimpleRouteJson,
  representedPadObstacleIndexes: ReadonlySet<number>,
): Set<number> => {
  const fixedCopperIndexes = getFixedCopperObstacleIndexes({
    inputSrj,
    representedPadObstacleIndexes,
  })
  const fixedViaIndexes = new Set<number>()
  for (const obstacleIndex of fixedCopperIndexes) {
    const obstacle = inputSrj.obstacles[obstacleIndex]!
    if (obstacle.shape === "circle" && obstacle.layers.length > 1) {
      fixedViaIndexes.add(obstacleIndex)
    }
  }
  return fixedViaIndexes
}

export class Pipeline9HighDensityForceImproveSolver extends HighDensityForceImproveSolver {
  private asyncRunning = false
  private completedSample?: Pipeline9HighDensityForceImproveSampleOutput
  private readonly inputSrj: SimpleRouteJson
  private readonly fixedViaObstacleIndexes: ReadonlySet<number>
  private readonly resolveViaPadSample: ForceImproveViaPadResolver
  private readonly evaluateFixedObstacles: ReturnType<
    typeof createFixedObstacleViolationEvaluator
  >

  constructor(params: ForceImproveParams) {
    super(params)
    this.inputSrj = params.inputSrj
    const representedPadObstacleIndexes = new Set<number>()
    const staticCircuitJson = convertToCircuitJson(params.inputSrj, [], {
      originalSrj: params.inputSrj,
      includeOriginalConnections: true,
      representedPadObstacleIndexes,
    })
    this.fixedViaObstacleIndexes = selectFixedViaObstacleIndexes(
      params.inputSrj,
      representedPadObstacleIndexes,
    )
    this.resolveViaPadSample = createForceImproveViaPadValidator({
      inputSrj: params.inputSrj,
      staticCircuitJson,
      representedPadObstacleIndexes,
      hdRoutes: params.hdRoutes,
      fixedHdRoutes: this.fixedHdRoutes,
      nodeWithPortPoints: params.nodeWithPortPoints,
    })
    this.evaluateFixedObstacles = createFixedObstacleViolationEvaluator({
      srj: {
        ...params.inputSrj,
        traces: undefined,
        obstacles: params.inputSrj.obstacles.map(normalizeFixedObstacleShape),
      },
      routes: params.hdRoutes,
      traceClearance: resolveFixedTraceClearance(params.inputSrj),
      viaClearance: resolveFixedViaClearance(params.inputSrj),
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
    return this.evaluateFixedObstacles(candidateRoutes).some((violation) => {
      const baseline = originalSeverityByKey.get(violation.key) ?? 0
      return (
        violation.kind === "via" &&
        this.fixedViaObstacleIndexes.has(violation.obstacleIndex) &&
        violation.severity > baseline
      )
    })
  }

  private readCandidateRoutes(routeIndexes: number[]): HighDensityRoute[] {
    return routeIndexes.map((routeIndex) => {
      const route = this.improvedRoutesByIndex.get(routeIndex)
      if (!route) {
        throw new Error("Force improvement lost a node's candidate")
      }
      return route
    })
  }

  private applyResolvedNodeRoutes(
    nodeRoutes: {
      routeIndexes: number[]
      candidateRoutes: HighDensityRoute[]
    },
    resolvedRoutes: ReadonlyArray<HighDensityRoute> | undefined,
  ): void {
    if (resolvedRoutes === nodeRoutes.candidateRoutes) return
    if (!resolvedRoutes) {
      // Node routes move together; partial acceptance can cause peer shorts.
      for (const routeIndex of nodeRoutes.routeIndexes) {
        this.improvedRoutesByIndex.delete(routeIndex)
      }
      this.stats.improvedRouteCount = this.improvedRoutesByIndex.size
      return
    }
    for (const [index, routeIndex] of nodeRoutes.routeIndexes.entries()) {
      this.improvedRoutesByIndex.set(routeIndex, resolvedRoutes[index]!)
    }
    this.stats.improvedRouteCount = this.improvedRoutesByIndex.size
  }

  private validateImprovedSample(
    node: NodeWithPortPoints,
    routeIndexes: number[],
  ): void {
    const originalRoutes = routeIndexes.map(
      (routeIndex) => this.originalHdRoutes[routeIndex],
    )
    const candidateRoutes = this.readCandidateRoutes(routeIndexes)
    const nodeRoutes = { routeIndexes, candidateRoutes }
    if (this.worsensFixedViaClearance(originalRoutes, candidateRoutes)) {
      this.applyResolvedNodeRoutes(nodeRoutes, undefined)
      return
    }
    const resolvedRoutes = this.resolveViaPadSample({
      routeIndexes,
      originalRoutes,
      candidateRoutes,
      fixedRoutes: this.getFixedRoutesForNode(node),
      worsensFixedViaClearance: (routes) =>
        this.worsensFixedViaClearance(originalRoutes, routes),
    })
    this.applyResolvedNodeRoutes(nodeRoutes, resolvedRoutes)
  }

  private canStepBefore(iterationCeiling: number): boolean {
    if (this.solved) return false
    if (this.failed) return false
    return this.iterations < iterationCeiling
  }

  private beginAsyncSolve(stopAtIteration: number): boolean {
    if (this.asyncRunning) {
      throw new Error(
        "High-density force improvement solveAsync is already running",
      )
    }
    if (!this.canStepBefore(stopAtIteration)) return false
    this.asyncRunning = true
    return true
  }

  private applyWorkerOutcome(outcome: SampleWorkerOutcome): void {
    if (outcome.type === "error") {
      throw outcome.error
    }
    this.completedSample = outcome.result
    this.step()
  }

  private dispatchWorkerSamples(
    runtime: SolverRuntimeExecutor,
    iterationBudget: number,
  ): Array<Promise<SampleWorkerOutcome>> {
    // A node consumes one native step; leave the exhaustion step to the host.
    const parallelSampleCount = Math.max(
      0,
      Math.floor(iterationBudget - this.iterations),
    )
    return this.sampleEntries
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
                const route = this.originalHdRoutes[routeIndex]
                const name = route.connectionName
                return [name, this.colorMap[name]]
              }),
            ),
          })
          .then(
            (result): SampleWorkerOutcome => ({ type: "result", result }),
            (error: unknown): SampleWorkerOutcome => ({
              type: "error",
              error,
            }),
          ),
      )
  }

  async solveAsync(
    runtime?: SolverRuntimeExecutor,
    stopAtIteration = Infinity,
  ): Promise<void> {
    if (!this.beginAsyncSolve(stopAtIteration)) return
    const startTime = performance.now()
    try {
      if (runtime !== undefined) {
        const iterationBudget = Math.min(this.MAX_ITERATIONS, stopAtIteration)
        const pending = this.dispatchWorkerSamples(runtime, iterationBudget)
        for (const promise of pending) {
          if (!this.canStepBefore(iterationBudget)) break
          this.applyWorkerOutcome(await promise)
        }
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
    while (this.canStepBefore(stopAtIteration)) {
      this.step()
    }
  }

  private publishWorkerSample(
    result: Pipeline9HighDensityForceImproveSampleOutput,
  ): void {
    const entry = this.sampleEntries[this.activeSampleIndex]
    if (!entry || result.routes.length !== entry.routeIndexes.length) {
      throw new Error("Force-improve result does not match the current node")
    }
    for (const [index, routeIndex] of entry.routeIndexes.entries()) {
      this.improvedRoutesByIndex.set(routeIndex, result.routes[index])
    }
    this.validateImprovedSample(entry.node, entry.routeIndexes)
    this.latestVisualization = result.latestVisualization
    this.activeSampleIndex += 1
    this.stats = {
      nodeAssignmentMargin: this.nodeAssignmentMargin,
      sampleCount: this.sampleEntries.length,
      improvedNodeCount: this.activeSampleIndex,
      improvedRouteCount: this.improvedRoutesByIndex.size,
      totalStepsPerNode: this.totalStepsPerNode,
    }
    if (this.activeSampleIndex >= this.sampleEntries.length) {
      this.solved = true
    }
  }

  override _step(): void {
    const result = this.completedSample
    if (!result) {
      const entry = this.sampleEntries[this.activeSampleIndex]
      super._step()
      if (entry) this.validateImprovedSample(entry.node, entry.routeIndexes)
      return
    }
    this.completedSample = undefined
    this.publishWorkerSample(result)
  }
}
