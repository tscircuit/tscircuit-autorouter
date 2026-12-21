import { BgaEscapeRoutingSolver } from "@tscircuit/bga-escape-routing-solver"
import type { GraphicsObject } from "graphics-debug"
import {
  getBgaEscapeRoutingInput,
  type BgaEscapeBoard,
} from "./getBgaEscapeRoutingInput"
import {
  getBgaEscapeHdRoutes,
  type CompletedBoardPlan,
} from "./getBgaEscapeHdRoutes"
import { PIPELINE9_MAX_ITERATIONS_PER_EFFORT } from "./pipeline9IterationBudget"
import { planPreloadedBranches } from "./planPreloadedBranches"
import Flatbush from "flatbush"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type {
  SegmentPortPoint,
  SharedEdgeSegment,
} from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"
import type { SimpleRouteJson } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { minimumDistanceBetweenSegments } from "lib/utils/minimumDistanceBetweenSegments"
import { assignPreloadedTraceToBoundary } from "./assignPreloadedTraceToBoundary"
import { createPreloadedCopperLookup } from "./createPreloadedCopperLookup"
import {
  getPreloadedClearanceGapPorts,
  type ClearanceGapPort,
} from "./getPreloadedClearanceGapPorts"
import {
  getPreloadedTracePrimitives,
  PRELOADED_TRACE_TOLERANCE,
  type PreloadedTracePrimitive,
} from "./getPreloadedTracePrimitives"
import type { ClearanceGapIndex } from "./ClearanceGapIndex"
import type { PortPointId } from "./findConflictingGaps"

/**
 * Loads saved copper onto capacity-graph boundary ports. Empty clearance gaps
 * receive crossing ports without changing the mesh regions or trace geometry.
 */
export class PreloadedTraceGraphSolver extends BaseSolver {
  private readonly primitives: PreloadedTracePrimitive[]
  readonly clearanceGapsByPortId = new Map<PortPointId, ClearanceGapPort>()
  private readonly boundaryIndex: Flatbush | null
  private readonly sharedEdgeSegments: SharedEdgeSegment[]
  private readonly srj: SimpleRouteJson
  override activeSubSolver: BgaEscapeRoutingSolver | null = null
  private readonly bgaEscapeBoard?: BgaEscapeBoard
  private branches?: ReturnType<typeof planPreloadedBranches>
  completedBoardPlan?: CompletedBoardPlan

  constructor({
    sharedEdgeSegments,
    srj,
    bgaEscapeBoard,
  }: {
    sharedEdgeSegments: SharedEdgeSegment[]
    srj: SimpleRouteJson
    bgaEscapeBoard?: BgaEscapeBoard
  }) {
    super()
    this.sharedEdgeSegments = sharedEdgeSegments
    this.srj = srj
    this.bgaEscapeBoard = bgaEscapeBoard
    this.MAX_ITERATIONS = 1
    const routingInput =
      bgaEscapeBoard && getBgaEscapeRoutingInput(bgaEscapeBoard)
    if (bgaEscapeBoard && routingInput) {
      this.activeSubSolver = new BgaEscapeRoutingSolver(routingInput)
      // Keep the board router's existing budget, then load the fixed graph.
      this.MAX_ITERATIONS = this.activeSubSolver.MAX_ITERATIONS + 1
    } else if (bgaEscapeBoard) {
      this.branches = planPreloadedBranches(bgaEscapeBoard.inputSrj)
      if (this.branches)
        this.MAX_ITERATIONS = PIPELINE9_MAX_ITERATIONS_PER_EFFORT
    }
    this.primitives = getPreloadedTracePrimitives(srj)
    this.boundaryIndex =
      sharedEdgeSegments.length > 0
        ? new Flatbush(sharedEdgeSegments.length)
        : null
    if (this.boundaryIndex) {
      for (const segment of sharedEdgeSegments) {
        this.boundaryIndex.add(
          Math.min(segment.start.x, segment.end.x),
          Math.min(segment.start.y, segment.end.y),
          Math.max(segment.start.x, segment.end.x),
          Math.max(segment.start.y, segment.end.y),
        )
      }
      this.boundaryIndex.finish()
    }
  }

  override getSolverName(): string {
    return "PreloadedTraceGraphSolver"
  }

  override _step(): void {
    if (this.activeSubSolver) {
      this.stepBoardRouting()
      if (this.activeSubSolver || this.failed) return
    }
    if (this.branches) {
      const step = this.branches.next()
      if (!step.done) return
      this.branches = undefined
      if (!step.value) {
        this.failed = true
        this.error =
          "Could not complete all branches around fixed copper with board clearance"
        return
      }
      this.completedBoardPlan = step.value
    }
    const inputPortCount = this.sharedEdgeSegments.reduce(
      (count, segment) => count + segment.portPoints.length,
      0,
    )
    let boundaryDistanceCheckCount: number = 0
    for (const primitive of this.primitives) {
      if (this.boundaryIndex === null) break
      // Include near misses accepted by the exact geometric predicate. Keep
      // boundary order stable: competing fixed-net assignments are ordered.
      const candidates: number[] = this.boundaryIndex
        .search(
          Math.min(primitive.start.x, primitive.end.x) -
            PRELOADED_TRACE_TOLERANCE,
          Math.min(primitive.start.y, primitive.end.y) -
            PRELOADED_TRACE_TOLERANCE,
          Math.max(primitive.start.x, primitive.end.x) +
            PRELOADED_TRACE_TOLERANCE,
          Math.max(primitive.start.y, primitive.end.y) +
            PRELOADED_TRACE_TOLERANCE,
        )
        .sort((left, right) => left - right)
      for (const index of candidates) {
        const segment = this.sharedEdgeSegments[index]!
        boundaryDistanceCheckCount++
        if (
          minimumDistanceBetweenSegments(
            primitive.start,
            primitive.end,
            segment.start,
            segment.end,
          ) > PRELOADED_TRACE_TOLERANCE
        ) {
          continue
        }

        assignPreloadedTraceToBoundary({ segment, primitive })
      }
    }

    this.addClearanceGapPorts()
    const portPoints = this.sharedEdgeSegments.flatMap(
      (segment) => segment.portPoints,
    )
    const preloadedPortPoints = portPoints.filter(
      (portPoint) => (portPoint._preloadedFixedNetIds?.length ?? 0) > 0,
    )
    this.stats = {
      boundaryDistanceCheckCount,
      preloadedTraceCount: this.srj.traces?.length ?? 0,
      preloadedTraceShapeCount: this.primitives.length,
      inputBoundaryCount: this.sharedEdgeSegments.length,
      outputBoundaryCount: this.sharedEdgeSegments.length,
      inputPortCount,
      outputPortCount: portPoints.length,
      preloadedPortCount: preloadedPortPoints.length,
      tracePortAssignmentCount: preloadedPortPoints.reduce(
        (count, portPoint) =>
          count + (portPoint._preloadedTracePortAssignments?.length ?? 0),
        0,
      ),
      topologyChanged: portPoints.length !== inputPortCount,
    }
    this.solved = true
  }

  private stepBoardRouting(): void {
    const solver = this.activeSubSolver!
    solver.step()
    if (solver.failed) {
      this.failed = true
      this.error = `BGA escape routing: ${solver.error}`
      return
    }
    if (!solver.solved) return
    const board = this.bgaEscapeBoard!
    const routes = getBgaEscapeHdRoutes({
      inputSrj: board.inputSrj,
      pointPairs: board.pointPairs!,
      traces: solver.getOutput(),
    })
    if (!routes) {
      this.failed = true
      this.error = "BGA escape routing: candidate violates board clearance"
      return
    }
    this.completedBoardPlan = { routes, graphics: solver.visualize() }
    this.activeSubSolver = null
  }

  private addClearanceGapPorts(): void {
    if (!this.srj.traces?.some((trace) => trace.isFixed)) return
    const copperLookup = createPreloadedCopperLookup({
      srj: this.srj,
      connMap: getConnectivityMapFromSimpleRouteJson(this.srj),
      traceWidth: this.srj.minTraceWidth,
      viaDiameter: this.srj.minViaDiameter ?? 0.3,
    })
    for (const segment of this.sharedEdgeSegments) {
      for (const z of segment.availableZ) {
        for (const gap of getPreloadedClearanceGapPorts({
          segment,
          z,
          copperLookup,
        })) {
          segment.portPoints.push(gap.port)
          this.clearanceGapsByPortId.set(
            `${gap.port.segmentPortPointId}::${z}`,
            gap,
          )
        }
      }
    }
  }

  override visualize(): GraphicsObject {
    if (this.activeSubSolver) {
      return this.activeSubSolver.visualize()
    }
    if (this.completedBoardPlan) return this.completedBoardPlan.graphics
    return super.visualize()
  }

  getRoutablePortPoints(excludedGaps: ClearanceGapIndex): SegmentPortPoint[] {
    const portPoints = this.getOutput().flatMap((segment) => segment.portPoints)
    if (excludedGaps.gaps.length === 0) return portPoints

    const excludedPorts = new Set<SegmentPortPoint>()
    for (const gap of this.clearanceGapsByPortId.values()) {
      if (excludedGaps.has(gap)) excludedPorts.add(gap.port)
    }
    return portPoints.filter((port) => !excludedPorts.has(port))
  }

  getOutput(): SharedEdgeSegment[] {
    if (!this.solved) {
      throw new Error("PreloadedTraceGraphSolver has not solved yet")
    }
    return this.sharedEdgeSegments
  }
}
