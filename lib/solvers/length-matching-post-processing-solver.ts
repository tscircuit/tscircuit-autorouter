import {
  LengthMatchingNoSolutionError,
  LengthMatchingSolver,
  type LengthMatchingPair,
  PostProcessingSolver,
} from "@tscircuit/length-matching-solver"
import type { GraphicsObject } from "graphics-debug"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type {
  DifferentialPair,
  Obstacle,
  SimplifiedPcbTraces,
  SimpleRouteBus,
  SimpleRouteConnection,
} from "lib/types/srj-types"
import { BaseSolver } from "./BaseSolver"

type LengthMatchingPostProcessingSolverParams = {
  hdRoutes: HighDensityRoute[]
  differentialPairs: DifferentialPair[]
  differentialPairLanes?: LengthMatchingPair[]
  buses?: SimpleRouteBus[]
  connections?: SimpleRouteConnection[]
  traces?: SimplifiedPcbTraces
  obstacles: Obstacle[]
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  layerCount: number
  obstacleMargin?: number
}

const getLogicalConnectionLength = (
  routes: HighDensityRoute[],
  connectionName: string,
): number | undefined => {
  const matchingRoutes = routes.filter(
    (route) =>
      (route.rootConnectionName ?? route.connectionName) === connectionName,
  )
  if (matchingRoutes.length === 0) return undefined
  return matchingRoutes.reduce(
    (connectionLength, route) =>
      connectionLength +
      route.route.slice(1).reduce((routeLength, point, pointIndex) => {
        const previousPoint = route.route[pointIndex]!
        return (
          routeLength +
          Math.hypot(point.x - previousPoint.x, point.y - previousPoint.y)
        )
      }, 0),
    0,
  )
}

const getBusLengthMatchingPairs = (
  buses: SimpleRouteBus[],
  routes: HighDensityRoute[],
): DifferentialPair[] =>
  buses.flatMap((bus) => {
    const maxLengthSkew = bus.maxLengthSkew
    if (maxLengthSkew === undefined || bus.connectionNames.length < 2) return []
    const memberLengths = bus.connectionNames.map((connectionName) => {
      const length = getLogicalConnectionLength(routes, connectionName)
      if (length === undefined)
        throw new Error(
          `Length matching: bus "${bus.busId}" has no routed geometry for connection "${connectionName}"`,
        )
      return { connectionName, length }
    })
    const longestMember = memberLengths.reduce((longest, member) =>
      member.length > longest.length ? member : longest,
    )
    return memberLengths.flatMap((member): DifferentialPair[] =>
      member.connectionName === longestMember.connectionName
        ? []
        : [
            {
              connectionNames: [
                member.connectionName,
                longestMember.connectionName,
              ],
              lengthTolerance: maxLengthSkew,
            },
          ],
    )
  })

const getLogicalLengthMatchingConnections = (
  buses: SimpleRouteBus[],
  connections: SimpleRouteConnection[],
): SimpleRouteConnection[] => {
  const constrainedConnectionNames = new Set(
    buses.flatMap((bus) =>
      bus.maxLengthSkew === undefined ? [] : bus.connectionNames,
    ),
  )
  return connections.flatMap((connection) => {
    if (!constrainedConnectionNames.has(connection.name)) return []
    const firstPoint = connection.pointsToConnect[0]
    const lastPoint = connection.pointsToConnect.at(-1)
    if (!firstPoint || !lastPoint || firstPoint === lastPoint)
      throw new Error(
        `Length matching: bus connection "${connection.name}" needs at least two points`,
      )
    return [
      {
        ...connection,
        // The matcher tunes the sum of HD routes sharing this logical root.
        // Its connection declarations only identify the root and its terminals.
        pointsToConnect: [firstPoint, lastPoint],
      },
    ]
  })
}

const assertBusLengthSkew = (
  buses: SimpleRouteBus[],
  routes: HighDensityRoute[],
): void => {
  for (const bus of buses) {
    if (bus.maxLengthSkew === undefined || bus.connectionNames.length < 2)
      continue
    const lengths = bus.connectionNames.map((connectionName) => {
      const length = getLogicalConnectionLength(routes, connectionName)
      if (length === undefined)
        throw new Error(
          `Length matching: bus "${bus.busId}" lost routed geometry for connection "${connectionName}"`,
        )
      return length
    })
    const routedSkew = Math.max(...lengths) - Math.min(...lengths)
    if (routedSkew > bus.maxLengthSkew + 1e-6)
      throw new Error(
        `Length matching: bus "${bus.busId}" routed length skew ${routedSkew.toFixed(4)}mm exceeds ${bus.maxLengthSkew.toFixed(4)}mm`,
      )
  }
}

type QueuedLengthMatchingBatch = {
  pairs: LengthMatchingPair[]
  busId?: string
}

/** Keeps single-hop coupled routing, then matches exact lanes and bus roots. */
export class LengthMatchingPostProcessingSolver extends BaseSolver {
  private readonly differentialPairSolver: PostProcessingSolver
  private lengthMatchingSolver?: LengthMatchingSolver
  private queuedBatches?: QueuedLengthMatchingBatch[]
  private nextBatchIndex = 0
  private workingHdRoutes?: HighDensityRoute[]
  private originalConnectionsForLengthMatching?: SimpleRouteConnection[]
  private readonly skippedBusIds = new Set<string>()
  private outputHdRoutes?: HighDensityRoute[]

  constructor(
    private readonly params: LengthMatchingPostProcessingSolverParams,
  ) {
    super()
    this.differentialPairSolver = new PostProcessingSolver({
      hdRoutes: params.hdRoutes,
      differentialPairs: params.differentialPairs,
      traces: params.traces,
      obstacles: params.obstacles,
      bounds: params.bounds,
      layerCount: params.layerCount,
      minTraceToPadEdgeClearance: params.obstacleMargin,
    })
    const estimatedBatchCount = Math.max(
      1,
      (params.differentialPairLanes?.length ?? 0) +
        (params.buses ?? []).filter(
          (bus) =>
            bus.maxLengthSkew !== undefined && bus.connectionNames.length >= 2,
        ).length,
    )
    this.MAX_ITERATIONS =
      this.differentialPairSolver.MAX_ITERATIONS +
      estimatedBatchCount * 100_000 +
      10
  }

  override getSolverName(): string {
    return "LengthMatchingPostProcessingSolver"
  }

  override getConstructorParams(): [LengthMatchingPostProcessingSolverParams] {
    return [this.params]
  }

  private hasCandidateSegmentsForAllBusPairs(
    pairs: DifferentialPair[],
  ): boolean {
    for (const pair of pairs) {
      const probe = new LengthMatchingSolver({
        hdRoutes: this.workingHdRoutes!,
        originalConnections: this.originalConnectionsForLengthMatching!,
        differentialPairs: [pair],
        traces: this.params.traces,
        obstacles: this.params.obstacles,
        bounds: this.params.bounds,
        layerCount: this.params.layerCount,
        obstacleMargin: this.params.obstacleMargin,
      })
      try {
        // First step only validates the pair and checks whether the shorter
        // member has at least one straight segment long enough for a meander.
        probe.step()
      } catch (error) {
        if (!(error instanceof LengthMatchingNoSolutionError)) throw error
        return false
      }
    }
    return true
  }

  private startNextBatch(): boolean {
    while (
      this.queuedBatches &&
      this.nextBatchIndex < this.queuedBatches.length
    ) {
      const batch = this.queuedBatches[this.nextBatchIndex++]!
      const { pairs, busId } = batch
      if (pairs.length === 0) continue
      if (
        busId !== undefined &&
        !this.hasCandidateSegmentsForAllBusPairs(pairs as DifferentialPair[])
      ) {
        this.skippedBusIds.add(busId)
        this.stats.skippedLengthMatchingBatchCount =
          Number(this.stats.skippedLengthMatchingBatchCount ?? 0) + 1
        continue
      }
      this.lengthMatchingSolver = new LengthMatchingSolver({
        hdRoutes: this.workingHdRoutes!,
        originalConnections: this.originalConnectionsForLengthMatching!,
        differentialPairs: pairs,
        traces: this.params.traces,
        obstacles: this.params.obstacles,
        bounds: this.params.bounds,
        layerCount: this.params.layerCount,
        obstacleMargin: this.params.obstacleMargin,
      })
      return true
    }
    return false
  }

  private acceptBestEffortAndAdvance(
    activeBatch: QueuedLengthMatchingBatch | undefined,
    buses: SimpleRouteBus[],
  ): void {
    if (activeBatch?.busId !== undefined) {
      this.skippedBusIds.add(activeBatch.busId)
    } else if (this.lengthMatchingSolver) {
      this.workingHdRoutes =
        this.lengthMatchingSolver.getBestEffortOutput().matchedHdRoutes
    }
    this.stats.skippedLengthMatchingBatchCount =
      Number(this.stats.skippedLengthMatchingBatchCount ?? 0) + 1
    if (!this.startNextBatch()) {
      this.finishLengthMatching(buses)
    }
  }

  private finishLengthMatching(buses: SimpleRouteBus[]): void {
    this.outputHdRoutes = this.workingHdRoutes!
    assertBusLengthSkew(
      buses.filter((bus) => !this.skippedBusIds.has(bus.busId)),
      this.outputHdRoutes,
    )
    this.solved = true
  }

  override _step(): void {
    const { buses = [], connections = [] } = this.params
    if (!this.differentialPairSolver.solved) {
      this.differentialPairSolver.step()
      if (this.differentialPairSolver.failed) {
        this.failed = true
        this.error = this.differentialPairSolver.error
      }
      return
    }

    if (!this.queuedBatches) {
      const hdRoutes = this.differentialPairSolver.getOutput().hdRoutes
      const batches: QueuedLengthMatchingBatch[] = [
        ...(this.params.differentialPairLanes ?? []).map((pair) => ({
          pairs: [pair],
        })),
        ...buses.flatMap((bus) => {
          const pairs = getBusLengthMatchingPairs([bus], hdRoutes)
          return pairs.length === 0 ? [] : [{ pairs, busId: bus.busId }]
        }),
      ]
      this.queuedBatches = batches
      this.workingHdRoutes = hdRoutes
      this.originalConnectionsForLengthMatching = [
        ...connections,
        ...getLogicalLengthMatchingConnections(buses, connections),
      ]
      if (!this.startNextBatch()) {
        this.finishLengthMatching(buses)
      }
      return
    }

    const activeBatch = this.queuedBatches[this.nextBatchIndex - 1]
    try {
      this.lengthMatchingSolver!.step()
    } catch (error) {
      if (!(error instanceof LengthMatchingNoSolutionError)) throw error
      this.acceptBestEffortAndAdvance(activeBatch, buses)
      return
    }
    if (this.lengthMatchingSolver!.failed) {
      if (this.lengthMatchingSolver!.error?.endsWith("ran out of iterations")) {
        this.acceptBestEffortAndAdvance(activeBatch, buses)
        return
      }
      this.failed = true
      this.error = this.lengthMatchingSolver!.error
      return
    }
    if (!this.lengthMatchingSolver!.solved) return
    this.workingHdRoutes =
      this.lengthMatchingSolver!.getOutput().matchedHdRoutes
    if (!this.startNextBatch()) {
      this.finishLengthMatching(buses)
    }
  }

  getOutput(): { hdRoutes: HighDensityRoute[] } {
    if (!this.solved || !this.outputHdRoutes)
      throw new Error(
        "LengthMatchingPostProcessingSolver output requested before completion",
      )
    return { hdRoutes: this.outputHdRoutes }
  }

  override visualize(): GraphicsObject {
    return (
      this.lengthMatchingSolver?.visualize() ??
      this.differentialPairSolver.visualize()
    )
  }
}
