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
  private readonly validationParams: ValidatedMultiHeadPolyLineParams
  private cachedPhysicalNode?: NodeWithPortPoints
  private cachedProjectionContext?: ObstacleProjectionContext
  private cachedRootByConnection?: ReadonlyMap<string, string | undefined>
  private bestBoardValidCandidate: Candidate | null = null
  private bestBoardValidMinGap = Number.NEGATIVE_INFINITY
  private readonly seedCandidates: Candidate[] = []

  constructor(params: ValidatedMultiHeadPolyLineParams) {
    super(params)
    this.validationParams = params
  }

  private getPhysicalNode(): NodeWithPortPoints {
    this.cachedPhysicalNode ??= unscaleNodeToBoard(
      this.nodeWithPortPoints,
      this.validationParams.coordinateScale ?? 1,
    )
    return this.cachedPhysicalNode
  }

  private getRootByConnection(): ReadonlyMap<string, string | undefined> {
    this.cachedRootByConnection ??= new Map(
      this.nodeWithPortPoints.portPoints.map((port) => [
        port.connectionName,
        port.rootConnectionName,
      ]),
    )
    return this.cachedRootByConnection
  }

  private getProjectionContext(): ObstacleProjectionContext {
    if (this.cachedProjectionContext) return this.cachedProjectionContext
    const params = this.validationParams
    const coordinateScale = params.coordinateScale ?? 1
    const physicalNode = this.getPhysicalNode()
    const viaPadClearance =
      params.viaToPadClearance ?? Math.min(params.boardTraceMargin, 0.1)
    const foreignByConnection = buildForeignObstaclesByConnection(
      physicalNode,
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
    const halfW = physicalNode.width / 2
    const halfH = physicalNode.height / 2
    this.cachedProjectionContext = {
      frame: {
        center: this.nodeWithPortPoints.center,
        coordinateScale,
      },
      physicalBounds: {
        minX: physicalNode.center.x - halfW,
        maxX: physicalNode.center.x + halfW,
        minY: physicalNode.center.y - halfH,
        maxY: physicalNode.center.y + halfH,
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
    return this.cachedProjectionContext
  }

  private convertPolyLinesToBoardRoutes(
    polyLines: ReadonlyArray<PolyLine2>,
  ): HighDensityIntraNodeRoute[] {
    const projectionContext = this.getProjectionContext()
    const rootByConnection = this.getRootByConnection()
    const regionId = this.nodeWithPortPoints.capacityMeshNodeId
    const localRoutes = polyLines.map((polyLine) =>
      convertSinglePolyLineToLocalRoute(polyLine, {
        regionId,
        rootConnectionName: rootByConnection.get(polyLine.connectionName),
        traceThickness: projectionContext.boardTraceThickness,
        viaDiameter: this.viaDiameter,
      }),
    )
    return unscaleIntraNodeRoutesToBoard(localRoutes, projectionContext.frame)
  }

  private passesBoardCopperDrc(
    polyLines: ReadonlyArray<PolyLine2>,
    minWireClearance: number,
  ): boolean {
    const projectionContext = this.getProjectionContext()
    if (
      !allPolyLinesClearForeignCopper(polyLines, {
        context: projectionContext,
        minWireClearance,
      })
    ) {
      return false
    }
    const routes = this.convertPolyLinesToBoardRoutes(polyLines)
    const drcResult = evaluateIntraNodeBoardCopperDrc({
      node: this.getPhysicalNode(),
      routes,
      obstacles: this.validationParams.obstacles,
      connMap: this.connMap,
      layerCount: this.validationParams.layerCount,
      traceThickness: projectionContext.boardTraceThickness,
      viaDiameter: this.viaDiameter,
      traceClearance: minWireClearance,
      viaPadClearance: projectionContext.viaPadClearance,
      useCustomFixedClearances: true,
      materializeUnannotatedPads: true,
      checkSiblingViaClearance:
        minWireClearance >= projectionContext.boardTraceMargin - EPSILON,
      boardGeometry: this.validationParams.boardGeometry,
    })
    return drcResult.boardDrcIssueCount === 0
  }

  private observeSearchCandidate(candidate: Candidate): void {
    const minGapTarget = this.hyperParameters?.MINIMUM_FINAL_ACCEPTANCE_GAP
    if (minGapTarget === undefined || candidate.minGaps.length === 0) return
    const minGap = Math.min(...candidate.minGaps)
    if (!(minGap >= minGapTarget)) return
    if (this.seedCandidates.length < MAX_SEED_CANDIDATES) {
      this.seedCandidates.push(cloneCandidate(candidate))
    }
    if (!(minGap > this.bestBoardValidMinGap)) return
    const projectionContext = this.getProjectionContext()
    if (
      !allPolyLinesClearForeignCopper(candidate.polyLines, {
        context: projectionContext,
      })
    ) {
      return
    }
    this.bestBoardValidMinGap = minGap
    this.bestBoardValidCandidate = cloneCandidate(candidate)
  }

  private relaxSingleCandidateOffForeignCopper(
    seed: Candidate,
    minGapTarget: number,
  ): Candidate | null {
    const projectionContext = this.getProjectionContext()
    if (projectionContext.foreignByConnection.size === 0) return null
    const working = cloneCandidate(seed)
    let bestSnapshot: Candidate | null = null
    let bestMinGap = Number.NEGATIVE_INFINITY

    for (let step = 0; step < MAX_RELAXATION_STEPS; step += 1) {
      super.applyForcesToPolyLines(working.polyLines)
      projectPolyLinesAwayFromForeignCopper(
        working.polyLines,
        projectionContext,
      )
      const minGaps = this.computeMinGapBtwPolyLines(working.polyLines)
      if (minGaps.length === 0) continue
      const minGap = Math.min(...minGaps)
      if (!(minGap >= minGapTarget) || !(minGap > bestMinGap)) continue
      if (
        !allPolyLinesClearForeignCopper(working.polyLines, {
          context: projectionContext,
          minWireClearance: minGapTarget,
        })
      ) {
        continue
      }
      bestMinGap = minGap
      bestSnapshot = cloneCandidate({ ...working, minGaps })
    }

    if (!bestSnapshot) return null
    if (!this.passesBoardCopperDrc(bestSnapshot.polyLines, minGapTarget)) {
      return null
    }
    return bestSnapshot
  }

  private tryAcceptCandidate(
    candidate: Candidate | null,
    thresholds: {
      minGapTarget: number
      minViaClearance: number
      spilledOnly: boolean
    },
  ): boolean {
    if (!candidate || candidate.minGaps.length === 0) return false
    if (!(Math.min(...candidate.minGaps) >= thresholds.minGapTarget)) {
      return false
    }
    if (
      !allPolyLinesClearForeignCopper(candidate.polyLines, {
        context: this.getProjectionContext(),
        spilledOnly: thresholds.spilledOnly,
        minViaClearance: thresholds.minViaClearance,
      })
    ) {
      return false
    }
    this.lastCandidate = candidate
    this.solved = true
    this._setSolvedRoutes()
    return true
  }

  override checkIfSolved(
    candidate: Pick<Candidate, "polyLines" | "minGaps">,
  ): boolean {
    this.observeSearchCandidate(candidate as Candidate)
    return super.checkIfSolved(candidate)
  }

  override tryFinalAcceptance(): void {
    const minGapTarget = this.hyperParameters?.MINIMUM_FINAL_ACCEPTANCE_GAP
    const last = this.lastCandidate
    if (
      minGapTarget === undefined ||
      last === null ||
      last.minGaps.length === 0 ||
      !(Math.min(...last.minGaps) >= minGapTarget)
    ) {
      return
    }

    if (
      this.tryAcceptCandidate(last, {
        minGapTarget,
        minViaClearance: 0,
        spilledOnly: true,
      })
    ) {
      return
    }

    const projectionContext = this.getProjectionContext()

    const recorded = this.bestBoardValidCandidate
    if (
      recorded &&
      this.passesBoardCopperDrc(recorded.polyLines, minGapTarget) &&
      this.tryAcceptCandidate(recorded, {
        minGapTarget,
        minViaClearance: projectionContext.viaPadClearance,
        spilledOnly: false,
      })
    ) {
      return
    }

    for (const seed of [last, ...this.seedCandidates]) {
      const relaxed = this.relaxSingleCandidateOffForeignCopper(
        seed,
        minGapTarget,
      )
      if (!relaxed) continue
      this.lastCandidate = relaxed
      this.solved = true
      this._setSolvedRoutes()
      return
    }

    // Preserve native solvability when a tight pocket has no local DRC-free
    // placement so downstream force-improve and repair can handle the node.
    this.lastCandidate = last
    this.solved = true
    this._setSolvedRoutes()
  }
}
