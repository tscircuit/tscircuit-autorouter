import {
  LengthMatchingSolver,
  type LengthMatchingLane,
  type LengthMatchingPair,
  type PostProcessingError,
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
import { assertBusLengthSkew } from "./length-matching/assertBusLengthSkew"
import { getBusLengthMatchingPairs } from "./length-matching/getBusLengthMatchingPairs"
import { getLogicalLengthMatchingConnections } from "./length-matching/getLogicalLengthMatchingConnections"
import { includesRoute } from "./length-matching/includesRoute"

export type MatchingBus = Pick<SimpleRouteBus, "busId" | "maxLengthSkew"> & {
  connectionNames: LengthMatchingLane[]
}

type LengthMatchingPostProcessingSolverParams = {
  hdRoutes: HighDensityRoute[]
  differentialPairs: DifferentialPair[]
  differentialPairLanes?: LengthMatchingPair[]
  buses?: MatchingBus[]
  connections?: SimpleRouteConnection[]
  traces?: SimplifiedPcbTraces
  obstacles: Obstacle[]
  bounds: { minX: number; maxX: number; minY: number; maxY: number }
  layerCount: number
  obstacleMargin?: number
}

/** Keeps single-hop coupled routing, then matches exact lanes and bus roots. */
export class LengthMatchingPostProcessingSolver extends BaseSolver {
  postProcessingErrors: PostProcessingError[] = []
  private readonly differentialPairSolver: PostProcessingSolver
  private lengthMatchingSolver?: LengthMatchingSolver
  private readonly fallbackPairs: DifferentialPair[] = []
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
    this.MAX_ITERATIONS =
      this.differentialPairSolver.MAX_ITERATIONS + 100_000 + 10
  }

  override getSolverName(): string {
    return "LengthMatchingPostProcessingSolver"
  }

  override getConstructorParams(): [LengthMatchingPostProcessingSolverParams] {
    return [this.params]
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

    if (!this.lengthMatchingSolver) {
      const { hdRoutes, postProcessingErrors } =
        this.differentialPairSolver.getOutput()
      this.postProcessingErrors = postProcessingErrors
      // If coupling failed, bus tuning can still match the two exact routes.
      // Run their own tighter length constraint last and keep the failure visible.
      const tunedLanes = buses.flatMap((bus) =>
        bus.maxLengthSkew === undefined ? [] : bus.connectionNames,
      )
      for (const error of postProcessingErrors) {
        if (error.stage !== "differentialPairReroutingSolver") continue
        const pair = this.params.differentialPairs.find(({ connectionNames }) =>
          connectionNames.every((name) =>
            error.connectionNames?.includes(name),
          ),
        )
        if (!pair) continue
        const touchesBus = hdRoutes.some(
          (route) =>
            pair.connectionNames.includes(route.connectionName) &&
            tunedLanes.some((lane) => includesRoute(lane, route)),
        )
        if (touchesBus) this.fallbackPairs.push(pair)
      }
      const differentialPairs = [
        ...(this.params.differentialPairLanes ?? []),
        ...getBusLengthMatchingPairs(buses, hdRoutes),
        ...this.fallbackPairs.map(
          ({
            connectionNames: [a, b],
            lengthTolerance,
          }): LengthMatchingPair => ({
            connectionNames: [[a], [b]],
            lengthTolerance,
          }),
        ),
      ]
      if (differentialPairs.length === 0) {
        this.outputHdRoutes = hdRoutes
        this.solved = true
        return
      }
      this.lengthMatchingSolver = new LengthMatchingSolver({
        hdRoutes,
        originalConnections: [
          ...connections,
          ...getLogicalLengthMatchingConnections(buses, connections),
        ],
        differentialPairs,
        traces: this.params.traces,
        obstacles: this.params.obstacles,
        bounds: this.params.bounds,
        layerCount: this.params.layerCount,
        obstacleMargin: this.params.obstacleMargin,
      })
      return
    }

    this.lengthMatchingSolver.step()
    if (this.lengthMatchingSolver.failed) {
      this.failed = true
      this.error = this.lengthMatchingSolver.error
      return
    }
    if (!this.lengthMatchingSolver.solved) return
    this.outputHdRoutes = this.lengthMatchingSolver.getOutput().matchedHdRoutes
    if (buses.length && this.params.differentialPairs.length) {
      // The second pass may use coupled copper as a reference, but cannot
      // preserve its coupling constraints if it adds a meander to either leg.
      const coupled = new Set(
        this.params.differentialPairs.flatMap((pair) => pair.connectionNames),
      )
      for (const {
        connectionNames: [a, b],
        lengthTolerance,
      } of this.fallbackPairs) {
        assertBusLengthSkew(
          [
            {
              busId: [a, b].join("/"),
              connectionNames: [[a], [b]],
              maxLengthSkew: lengthTolerance,
            },
          ],
          this.outputHdRoutes,
        )
        coupled.delete(a)
        coupled.delete(b)
      }
      const [input] = this.lengthMatchingSolver.getConstructorParams()
      for (const [index, route] of input.hdRoutes.entries()) {
        if (!coupled.has(route.connectionName)) continue
        const bus = buses.find(
          (bus) =>
            bus.maxLengthSkew !== undefined &&
            bus.connectionNames.some((lane) => includesRoute(lane, route)),
        )
        if (!bus) continue
        const matched = this.outputHdRoutes[index]!.route
        if (
          matched.length !== route.route.length ||
          matched.some(({ x, y, z }, i) => {
            const point = route.route[i]!
            return x !== point.x || y !== point.y || z !== point.z
          })
        )
          throw new Error(
            `Length matching: bus "${bus.busId}" cannot retune coupled differential pair route "${route.connectionName}"`,
          )
      }
    }
    assertBusLengthSkew(buses, this.outputHdRoutes)
    this.solved = true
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
