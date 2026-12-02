import type { Obstacle } from "lib/types"
import type { HighDensityBoardGeometry } from "lib/types/high-density-board-geometry"
import type {
  HighDensityIntraNodeRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import { MultiHeadPolyLineIntraNodeSolver3 } from "../HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/MultiHeadPolyLineIntraNodeSolver3_ViaPossibilitiesSolverIntegration"
import type { Candidate } from "../HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/types1"
import type { PolyLine2 } from "../HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/types2"
import {
  evaluateIntraNodeBoardCopperDrc,
  unscaleIntraNodeRoutesToBoard,
} from "./evaluateIntraNodeBoardCopperDrc"
import {
  allPolyLinesClearForeignCopper,
  buildForeignObstaclesByConnection,
  type ObstacleProjectionContext,
  projectPolyLinesAwayFromForeignCopper,
  toBoardPoint,
} from "./projectPolyLinesAwayFromForeignCopper"

type BasePolyLineParams = ConstructorParameters<
  typeof MultiHeadPolyLineIntraNodeSolver3
>[0]

export type ValidatedMultiHeadPolyLineParams = BasePolyLineParams & {
  obstacles: Obstacle[]
  layerCount: number
  boardTraceThickness: number
  boardTraceMargin: number
  viaToPadClearance?: number
  coordinateScale?: number
  allowBlindAndBuriedVias?: boolean
  boardGeometry?: HighDensityBoardGeometry
}

const EPSILON = 1e-6
const MAX_RELAXATION_STEPS = 48
const MAX_SEED_CANDIDATES = 3

const unscaleNodeToBoard = (
  node: NodeWithPortPoints,
  coordinateScale: number,
): NodeWithPortPoints => {
  if (coordinateScale === 1) return node
  const frame = { center: node.center, coordinateScale }
  return {
    ...node,
    width: node.width / coordinateScale,
    height: node.height / coordinateScale,
    portPoints: node.portPoints.map((port) => ({
      ...port,
      ...toBoardPoint(port, frame),
    })),
  }
}

const cloneCandidate = (candidate: Candidate): Candidate => ({
  ...candidate,
  minGaps: [...candidate.minGaps],
  polyLines: candidate.polyLines.map((polyLine) => ({
    ...polyLine,
    start: { ...polyLine.start },
    end: { ...polyLine.end },
    mPoints: polyLine.mPoints.map((point) => ({ ...point })),
  })),
})

const convertSinglePolyLineToLocalRoute = (
  polyLine: PolyLine2,
  routeSpec: {
    regionId: string
    rootConnectionName?: string
    traceThickness: number
    viaDiameter: number
  },
): HighDensityIntraNodeRoute => {
  const routePoints: Array<{ x: number; y: number; z: number }> = []
  const vias: Array<{ x: number; y: number }> = []
  const fullPath = [polyLine.start, ...polyLine.mPoints, polyLine.end]
  for (const point of fullPath) {
    routePoints.push({ x: point.x, y: point.y, z: point.z1 })
    if (point.z1 !== point.z2) {
      vias.push({ x: point.x, y: point.y })
      routePoints.push({ x: point.x, y: point.y, z: point.z2 })
    }
  }
  return {
    connectionName: polyLine.connectionName,
    rootConnectionName: routeSpec.rootConnectionName,
    regionId: routeSpec.regionId,
    traceThickness: routeSpec.traceThickness,
    viaDiameter: routeSpec.viaDiameter,
    route: routePoints,
    vias,
  }
}

/**
 * Validates spilled vias from negative-padding polyline candidates against
 * physical board copper without perturbing nodes whose native vias are clean.
 */
export class MultiHeadPolyLineIntraNodeSolver3WithDrcValidation extends MultiHeadPolyLineIntraNodeSolver3 {
  private readonly physicalNode: NodeWithPortPoints
  private readonly projectionContext: ObstacleProjectionContext
  private readonly validationParams: ValidatedMultiHeadPolyLineParams
  private readonly rootByConnection: ReadonlyMap<string, string | undefined>
  private bestBoardValidCandidate: Candidate | null = null
  private bestBoardValidMinGap = Number.NEGATIVE_INFINITY
  private readonly seedCandidates: Candidate[] = []

  constructor(params: ValidatedMultiHeadPolyLineParams) {
    super(params)
    this.validationParams = params
    const coordinateScale = params.coordinateScale ?? 1
    this.physicalNode = unscaleNodeToBoard(
      this.nodeWithPortPoints,
      coordinateScale,
    )
    this.rootByConnection = new Map(
      this.nodeWithPortPoints.portPoints.map((port) => [
        port.connectionName,
        port.rootConnectionName,
      ]),
    )
    const viaPadClearance =
      params.viaToPadClearance ?? Math.min(params.boardTraceMargin, 0.1)
    const foreignByConnection = buildForeignObstaclesByConnection(
      this.physicalNode,
      {
        obstacles: params.obstacles,
        connMap: this.connMap,
        layerCount: params.layerCount,
        boardTraceThickness: params.boardTraceThickness,
        viaDiameter: this.viaDiameter,
        clearanceReach: Math.max(params.boardTraceMargin, viaPadClearance),
      },
    )
    const acceptGap = params.hyperParameters?.MINIMUM_FINAL_ACCEPTANCE_GAP
    const halfW = this.physicalNode.width / 2
    const halfH = this.physicalNode.height / 2
    this.projectionContext = {
      frame: {
        center: this.nodeWithPortPoints.center,
        coordinateScale,
      },
      physicalBounds: {
        minX: this.physicalNode.center.x - halfW,
        maxX: this.physicalNode.center.x + halfW,
        minY: this.physicalNode.center.y - halfH,
        maxY: this.physicalNode.center.y + halfH,
      },
      layerCount: params.layerCount,
      allowBlindAndBuriedVias: params.allowBlindAndBuriedVias ?? false,
      viaDiameter: this.viaDiameter,
      boardTraceThickness: params.boardTraceThickness,
      boardTraceMargin: params.boardTraceMargin,
      viaPadClearance,
      wireGapFloor: Math.max(acceptGap ?? 0.003, 0.003),
      bounds: this.bounds,
      clampWirePadding: this.traceWidth / 2 + this.BOUNDARY_PADDING,
      foreignByConnection,
    }
  }

  private convertPolyLinesToBoardRoutes(
    polyLines: ReadonlyArray<PolyLine2>,
  ): HighDensityIntraNodeRoute[] {
    const regionId = this.nodeWithPortPoints.capacityMeshNodeId
    const localRoutes = polyLines.map((polyLine) =>
      convertSinglePolyLineToLocalRoute(polyLine, {
        regionId,
        rootConnectionName: this.rootByConnection.get(polyLine.connectionName),
        traceThickness: this.projectionContext.boardTraceThickness,
        viaDiameter: this.viaDiameter,
      }),
    )
    return unscaleIntraNodeRoutesToBoard(
      localRoutes,
      this.projectionContext.frame,
    )
  }

  private passesBoardCopperDrc(
    polyLines: ReadonlyArray<PolyLine2>,
    minWireClearance: number,
  ): boolean {
    const cleared = allPolyLinesClearForeignCopper(polyLines, {
      context: this.projectionContext,
      minWireClearance,
    })
    if (!cleared) return false
    const routes = this.convertPolyLinesToBoardRoutes(polyLines)
    const drcResult = evaluateIntraNodeBoardCopperDrc({
      node: this.physicalNode,
      routes,
      obstacles: this.validationParams.obstacles,
      connMap: this.connMap,
      layerCount: this.validationParams.layerCount,
      traceThickness: this.projectionContext.boardTraceThickness,
      viaDiameter: this.viaDiameter,
      traceClearance: minWireClearance,
      viaPadClearance: this.projectionContext.viaPadClearance,
      useCustomFixedClearances: true,
      materializeUnannotatedPads: true,
      checkSiblingViaClearance:
        minWireClearance >= this.projectionContext.boardTraceMargin - EPSILON,
      boardGeometry: this.validationParams.boardGeometry,
    })
    return drcResult.boardDrcIssueCount === 0
  }

  private observeSearchCandidate(candidate: Candidate): void {
    const minGapTarget = this.hyperParameters?.MINIMUM_FINAL_ACCEPTANCE_GAP
    if (minGapTarget === undefined || candidate.minGaps.length === 0) return
    const minGap = Math.min(...candidate.minGaps)
    if (minGap < minGapTarget) return
    if (this.seedCandidates.length < MAX_SEED_CANDIDATES) {
      this.seedCandidates.push(cloneCandidate(candidate))
    }
    if (minGap <= this.bestBoardValidMinGap) return
    const spillOk = allPolyLinesClearForeignCopper(candidate.polyLines, {
      context: this.projectionContext,
    })
    if (!spillOk) return
    this.bestBoardValidMinGap = minGap
    this.bestBoardValidCandidate = cloneCandidate(candidate)
  }

  private stepRelaxedSnapshot(
    working: Candidate,
    thresholds: { minGapTarget: number; bestMinGap: number },
  ): { snapshot: Candidate; minGap: number } | null {
    super.applyForcesToPolyLines(working.polyLines)
    projectPolyLinesAwayFromForeignCopper(
      working.polyLines,
      this.projectionContext,
    )
    const minGaps = this.computeMinGapBtwPolyLines(working.polyLines)
    if (minGaps.length === 0) return null
    const minGap = Math.min(...minGaps)
    if (minGap < thresholds.minGapTarget) return null
    if (minGap <= thresholds.bestMinGap) return null
    const cleared = allPolyLinesClearForeignCopper(working.polyLines, {
      context: this.projectionContext,
      minWireClearance: thresholds.minGapTarget,
    })
    if (!cleared) return null
    return { snapshot: cloneCandidate({ ...working, minGaps }), minGap }
  }

  private relaxSingleCandidateOffForeignCopper(
    seed: Candidate,
    minGapTarget: number,
  ): Candidate | null {
    if (this.projectionContext.foreignByConnection.size === 0) return null
    const working = cloneCandidate(seed)
    let bestSnapshot: Candidate | null = null
    let bestMinGap = Number.NEGATIVE_INFINITY
    for (let step = 0; step < MAX_RELAXATION_STEPS; step += 1) {
      const next = this.stepRelaxedSnapshot(working, {
        minGapTarget,
        bestMinGap,
      })
      if (!next) continue
      bestMinGap = next.minGap
      bestSnapshot = next.snapshot
    }
    if (!bestSnapshot) return null
    if (!this.passesBoardCopperDrc(bestSnapshot.polyLines, minGapTarget)) {
      return null
    }
    return bestSnapshot
  }

  private tryAcceptCandidateWithViaClearance(
    candidate: Candidate | null,
    thresholds: {
      minGapTarget: number
      minViaClearance: number
      spilledOnly: boolean
    },
  ): boolean {
    if (!candidate || candidate.minGaps.length === 0) return false
    if (Math.min(...candidate.minGaps) < thresholds.minGapTarget) return false
    const spillOk = allPolyLinesClearForeignCopper(candidate.polyLines, {
      context: this.projectionContext,
      spilledOnly: thresholds.spilledOnly,
      minViaClearance: thresholds.minViaClearance,
    })
    if (!spillOk) return false
    this.lastCandidate = candidate
    this.solved = true
    this._setSolvedRoutes()
    return true
  }

  private tryAcceptRecordedCandidate(minGapTarget: number): boolean {
    const recorded = this.bestBoardValidCandidate
    if (!recorded) return false
    if (!this.passesBoardCopperDrc(recorded.polyLines, minGapTarget)) {
      return false
    }
    return this.tryAcceptCandidateWithViaClearance(recorded, {
      minGapTarget,
      minViaClearance: this.projectionContext.viaPadClearance,
      spilledOnly: false,
    })
  }

  private tryAcceptRelaxedSeedCandidate(
    seeds: ReadonlyArray<Candidate>,
    minGapTarget: number,
  ): boolean {
    for (const seed of seeds) {
      const relaxed = this.relaxSingleCandidateOffForeignCopper(
        seed,
        minGapTarget,
      )
      if (!relaxed) continue
      this.lastCandidate = relaxed
      this.solved = true
      this._setSolvedRoutes()
      return true
    }
    return false
  }

  override checkIfSolved(
    candidate: Pick<Candidate, "polyLines" | "minGaps">,
  ): boolean {
    this.observeSearchCandidate(candidate as Candidate)
    return super.checkIfSolved(candidate)
  }

  private canAttemptFinalAcceptance(
    last: Candidate | null,
    minGapTarget: number | undefined,
  ): last is Candidate {
    if (minGapTarget === undefined || !last) return false
    if (last.minGaps.length === 0) return false
    return Math.min(...last.minGaps) >= minGapTarget
  }

  override tryFinalAcceptance(): void {
    const minGapTarget = this.hyperParameters?.MINIMUM_FINAL_ACCEPTANCE_GAP
    const last = this.lastCandidate
    // Never rescue a candidate that native final acceptance would have failed;
    // let other portfolio solvers take the node unless native acceptance fires.
    if (!this.canAttemptFinalAcceptance(last, minGapTarget)) return
    const target = minGapTarget!
    const nativeOk = this.tryAcceptCandidateWithViaClearance(last, {
      minGapTarget: target,
      minViaClearance: 0,
      spilledOnly: true,
    })
    if (nativeOk) return
    if (this.tryAcceptRecordedCandidate(target)) return
    const relaxedOk = this.tryAcceptRelaxedSeedCandidate(
      [last, ...this.seedCandidates],
      target,
    )
    if (relaxedOk) return
    // Preserve native solvability when a tight pocket has no local DRC-free
    // placement so downstream force-improve and repair can handle the node.
    this.lastCandidate = last
    this.solved = true
    this._setSolvedRoutes()
  }
}
