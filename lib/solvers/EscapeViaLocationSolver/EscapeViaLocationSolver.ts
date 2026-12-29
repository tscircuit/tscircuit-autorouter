import {
  distance,
  doSegmentsIntersect,
  getSegmentIntersection,
  pointToBoxDistance,
} from "@tscircuit/math-utils"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import {
  type ConnectionPoint,
  type Obstacle,
  type SimpleRouteConnection,
  type SimpleRouteJson,
  getConnectionPointLayers,
  isSingleLayerConnectionPoint,
} from "lib/types"
import {
  areIdsInitiallyConnected,
  getInitiallyConnectedMapFromSimpleRouteJson,
} from "lib/utils/get-initially-connected-map-from-simple-route-json"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { minimumDistanceBetweenSegments } from "lib/utils/minimumDistanceBetweenSegments"
import { isPointInRect } from "lib/utils/isPointInRect"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import { getPointKey } from "lib/utils/getPointKey"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import {
  doesSegmentCrossPolygonBoundary,
  isPointInOrOnPolygon,
} from "lib/utils/polygonContainment"
import { BaseSolver } from "../BaseSolver"
import { mergeConnections } from "../NetToPointPairsSolver/mergeConnections"
import { obstacleToSegments } from "../TraceKeepoutSolver/obstacleToSegments"
import { getConnectedCopperPourRepresentatives } from "./getConnectedCopperPourRepresentatives"

const ESCAPE_POINT_ID_PREFIX = "escape-via:"
const GEOMETRIC_TOLERANCE = 1e-4
const MAX_PROJECTED_FREE_SPACE_BONUS = 3

type Point2D = {
  x: number
  y: number
}

export interface EscapeViaMetadata {
  pointId: string
  x: number
  y: number
  connectionName: string
  rootConnectionName: string
  sourcePointIndex: number
  sourcePointId?: string
  sourceLayer: string
  targetLayer: string
  targetPourKey: string
}

interface EscapeViaCandidate extends EscapeViaMetadata {
  score: number
}

interface PointOwner {
  connection: SimpleRouteConnection
  pointIndex: number
}

export interface EscapeViaLocationSolverOptions {
  /** Net connectivity for ogSrj, reused from the pipeline after preprocessing. */
  connMap?: ConnectivityMap
  viaDiameter?: number
  minTraceWidth?: number
  obstacleMargin?: number
  viaKeepoutObstacles?: Obstacle[]
}

interface PointPlacementPlan {
  point: ConnectionPoint
  pointOwner: PointOwner
  sourceObstacle: Obstacle | undefined
  candidateCount: number
}

const getObstacleKey = (obstacle: Obstacle) =>
  obstacle.obstacleId ??
  [
    obstacle.layers.join("."),
    obstacle.center.x.toFixed(4),
    obstacle.center.y.toFixed(4),
    obstacle.width.toFixed(4),
    obstacle.height.toFixed(4),
  ].join(":")

const pointMatches = (
  a: Point2D,
  b: Point2D,
  tolerance = GEOMETRIC_TOLERANCE,
) => distance(a, b) <= tolerance

export class EscapeViaLocationSolver extends BaseSolver {
  override getSolverName(): string {
    return "EscapeViaLocationSolver"
  }

  viaDiameter: number
  viaRadius: number
  minTraceWidth: number
  obstacleMargin: number
  escapeOffset: number
  requiredTraceClearance: number
  requiredViaToPadClearance: number
  requiredViaToViaClearance: number
  outputSrj: SimpleRouteJson
  escapeViaMetadataByPointId: Map<string, EscapeViaMetadata>
  createdEscapeVias: EscapeViaMetadata[]
  nextEscapeViaIndex = 0
  private readonly initiallyConnectedMap: ConnectivityMap
  private readonly connMap: ConnectivityMap
  private readonly viaKeepoutObstacles: Obstacle[]

  constructor(
    public readonly ogSrj: SimpleRouteJson,
    opts: EscapeViaLocationSolverOptions = {},
  ) {
    super()
    this.viaDiameter = opts.viaDiameter ?? getViaDimensions(ogSrj).padDiameter
    this.viaRadius = this.viaDiameter / 2
    this.minTraceWidth = opts.minTraceWidth ?? ogSrj.minTraceWidth
    this.obstacleMargin =
      opts.obstacleMargin ?? ogSrj.defaultObstacleMargin ?? 0.15
    this.requiredViaToPadClearance = Math.max(
      this.obstacleMargin,
      ogSrj.minViaEdgeToPadEdgeClearance ?? 0,
    )
    this.escapeOffset =
      this.viaRadius +
      Math.max(this.minTraceWidth / 2, this.requiredViaToPadClearance)
    this.requiredTraceClearance =
      this.minTraceWidth / 2 + this.obstacleMargin / 2
    this.requiredViaToViaClearance = this.viaDiameter + this.obstacleMargin
    this.outputSrj = ogSrj
    this.escapeViaMetadataByPointId = new Map()
    this.createdEscapeVias = []
    this.initiallyConnectedMap =
      getInitiallyConnectedMapFromSimpleRouteJson(ogSrj)
    this.connMap = opts.connMap ?? getConnectivityMapFromSimpleRouteJson(ogSrj)
    this.viaKeepoutObstacles =
      opts.viaKeepoutObstacles ??
      ogSrj.obstacles.filter((obstacle) => obstacle.isViaKeepout === true)
  }

  private getConnectionNetIds(connection: SimpleRouteConnection): Set<string> {
    return new Set(
      [
        connection.name,
        ...(connection.__rootConnectionNames ?? []),
        connection.__netConnectionName,
      ].filter((id): id is string => Boolean(id)),
    )
  }

  private obstacleMatchesConnectionNet(
    obstacle: Obstacle,
    connectionNetIds: Set<string>,
  ): boolean {
    return obstacle.connectedTo.some((id) => connectionNetIds.has(id))
  }

  private getObstacleZs(obstacle: Obstacle): number[] {
    if (obstacle.__zLayers && obstacle.__zLayers.length > 0) {
      return obstacle.__zLayers
    }
    return obstacle.layers.map((layer) =>
      mapLayerNameToZ(layer, this.ogSrj.layerCount),
    )
  }

  private getViaSpanLayers(
    sourceLayer: string,
    targetLayer: string,
  ): {
    layers: string[]
    __zLayers: number[]
  } {
    const sourceZ = mapLayerNameToZ(sourceLayer, this.ogSrj.layerCount)
    const targetZ = mapLayerNameToZ(targetLayer, this.ogSrj.layerCount)
    // A through-hole via occupies every copper layer, even when its logical
    // connection ends at an inner plane.
    const minZ = this.ogSrj.allowBlindAndBuriedVias
      ? Math.min(sourceZ, targetZ)
      : 0
    const maxZ = this.ogSrj.allowBlindAndBuriedVias
      ? Math.max(sourceZ, targetZ)
      : this.ogSrj.layerCount - 1
    const zLayers = Array.from(
      { length: maxZ - minZ + 1 },
      (_, index) => minZ + index,
    )

    return {
      __zLayers: zLayers,
      layers: zLayers.map((z) => mapZToLayerName(z, this.ogSrj.layerCount)),
    }
  }

  private createEscapeViaObstacle(params: {
    escapeVia: EscapeViaMetadata
    connectionNetIds: Set<string>
  }): Obstacle {
    const { escapeVia, connectionNetIds } = params
    const { layers, __zLayers } = this.getViaSpanLayers(
      escapeVia.sourceLayer,
      escapeVia.targetLayer,
    )

    return {
      representsFutureVia: true,
      obstacleId: `escape-via-obstacle:${escapeVia.pointId}`,
      type: "rect",
      layers,
      __zLayers,
      center: {
        x: escapeVia.x,
        y: escapeVia.y,
      },
      width: this.viaDiameter,
      height: this.viaDiameter,
      connectedTo: Array.from(connectionNetIds),
    }
  }

  private selectSourceObstacle(params: {
    point: ConnectionPoint
    sourceLayer: string
    connectionNetIds: Set<string>
  }): Obstacle | undefined {
    const { point, sourceLayer, connectionNetIds } = params
    return this.ogSrj.obstacles
      .filter(
        (obstacle) =>
          !obstacle.isCopperPour &&
          !obstacle.isViaKeepout &&
          obstacle.layers.includes(sourceLayer) &&
          isPointInRect(point, obstacle),
      )
      .sort((a, b) => {
        const aDirectHit =
          a.connectedTo.includes(point.pointId ?? "") ||
          a.connectedTo.includes(point.pcb_port_id ?? "") ||
          this.obstacleMatchesConnectionNet(a, connectionNetIds)
        const bDirectHit =
          b.connectedTo.includes(point.pointId ?? "") ||
          b.connectedTo.includes(point.pcb_port_id ?? "") ||
          this.obstacleMatchesConnectionNet(b, connectionNetIds)
        if (aDirectHit !== bDirectHit) {
          return aDirectHit ? -1 : 1
        }
        return a.width * a.height - b.width * b.height
      })[0]
  }

  private getCandidatePositions(
    point: ConnectionPoint,
    sourceObstacle?: Obstacle,
  ): Point2D[] {
    if (!sourceObstacle) {
      return this.dedupeCandidatePositions([
        { x: point.x + this.escapeOffset, y: point.y },
        { x: point.x - this.escapeOffset, y: point.y },
        { x: point.x, y: point.y + this.escapeOffset },
        { x: point.x, y: point.y - this.escapeOffset },
        {
          x: point.x + this.escapeOffset,
          y: point.y + this.escapeOffset,
        },
        {
          x: point.x + this.escapeOffset,
          y: point.y - this.escapeOffset,
        },
        {
          x: point.x - this.escapeOffset,
          y: point.y + this.escapeOffset,
        },
        {
          x: point.x - this.escapeOffset,
          y: point.y - this.escapeOffset,
        },
      ])
    }

    const minX = sourceObstacle.center.x - sourceObstacle.width / 2
    const maxX = sourceObstacle.center.x + sourceObstacle.width / 2
    const minY = sourceObstacle.center.y - sourceObstacle.height / 2
    const maxY = sourceObstacle.center.y + sourceObstacle.height / 2
    const leftX = minX - this.escapeOffset
    const rightX = maxX + this.escapeOffset
    const bottomY = minY - this.escapeOffset
    const topY = maxY + this.escapeOffset
    const ySamples = this.getEdgeSamples(minY, maxY, point.y)
    const xSamples = this.getEdgeSamples(minX, maxX, point.x)
    const candidates: Point2D[] = []

    for (const y of ySamples) {
      candidates.push({ x: leftX, y }, { x: rightX, y })
    }
    for (const x of xSamples) {
      candidates.push({ x, y: bottomY }, { x, y: topY })
    }

    return this.dedupeCandidatePositions(candidates)
  }

  private dedupeCandidatePositions(candidates: Point2D[]): Point2D[] {
    const deduped: Point2D[] = []
    for (const candidate of candidates) {
      if (deduped.some((existing) => pointMatches(existing, candidate))) {
        continue
      }
      deduped.push(candidate)
    }
    return deduped
  }

  private pushEdgeSample(
    samples: number[],
    value: number,
    min: number,
    max: number,
  ) {
    const clampedValue = Math.max(min, Math.min(max, value))
    if (
      samples.some(
        (existingValue) =>
          Math.abs(existingValue - clampedValue) <= GEOMETRIC_TOLERANCE,
      )
    ) {
      return
    }
    samples.push(clampedValue)
  }

  private getEdgeSamples(
    min: number,
    max: number,
    preferred: number,
  ): number[] {
    const samples: number[] = []
    const span = max - min
    this.pushEdgeSample(samples, preferred, min, max)

    if (span <= GEOMETRIC_TOLERANCE) {
      return samples
    }

    this.pushEdgeSample(samples, min, min, max)
    this.pushEdgeSample(samples, max, min, max)
    this.pushEdgeSample(samples, (min + max) / 2, min, max)

    const clampedPreferred = Math.max(min, Math.min(max, preferred))
    const step = Math.max(this.requiredViaToViaClearance, GEOMETRIC_TOLERANCE)
    const stepCount = Math.ceil(span / step)

    for (let i = 1; i <= stepCount; i++) {
      const offset = i * step
      this.pushEdgeSample(samples, clampedPreferred + offset, min, max)
      this.pushEdgeSample(samples, clampedPreferred - offset, min, max)
    }

    return samples
  }

  private isInsideBoard(candidate: Point2D): boolean {
    const withinBounds =
      candidate.x >= this.ogSrj.bounds.minX + this.viaRadius &&
      candidate.x <= this.ogSrj.bounds.maxX - this.viaRadius &&
      candidate.y >= this.ogSrj.bounds.minY + this.viaRadius &&
      candidate.y <= this.ogSrj.bounds.maxY - this.viaRadius
    if (!withinBounds) {
      return false
    }

    if (this.ogSrj.outline && this.ogSrj.outline.length >= 3) {
      return isPointInOrOnPolygon(candidate, this.ogSrj.outline)
    }

    return true
  }

  private hasClearEscapePath(params: {
    sourcePoint: ConnectionPoint
    candidate: Point2D
    sourceLayer: string
    sourceObstacle?: Obstacle
  }): boolean {
    const { sourcePoint, candidate, sourceLayer, sourceObstacle } = params
    if (this.ogSrj.outline && this.ogSrj.outline.length >= 3) {
      const crossesOutline = doesSegmentCrossPolygonBoundary({
        start: sourcePoint,
        end: candidate,
        polygon: this.ogSrj.outline,
        margin: this.requiredTraceClearance,
      })

      if (crossesOutline) {
        return false
      }
    }

    for (const obstacle of this.ogSrj.obstacles) {
      if (obstacle === sourceObstacle) continue
      if (obstacle.isViaKeepout) continue
      if (!obstacle.layers.includes(sourceLayer)) continue

      if (isPointInRect(candidate, obstacle)) {
        return false
      }

      const obstacleSegments = obstacleToSegments(obstacle)
      const minDistance = Math.min(
        ...obstacleSegments.map((segment) =>
          minimumDistanceBetweenSegments(
            sourcePoint,
            candidate,
            segment.start,
            segment.end,
          ),
        ),
      )

      if (minDistance + GEOMETRIC_TOLERANCE < this.requiredTraceClearance) {
        return false
      }
    }

    return true
  }

  private getBoardBoundarySegments(): Array<{ start: Point2D; end: Point2D }> {
    if (this.ogSrj.outline && this.ogSrj.outline.length >= 3) {
      return this.ogSrj.outline.map((start, index) => ({
        start,
        end: this.ogSrj.outline![(index + 1) % this.ogSrj.outline!.length]!,
      }))
    }

    const { minX, maxX, minY, maxY } = this.ogSrj.bounds
    return [
      {
        start: { x: minX, y: minY },
        end: { x: maxX, y: minY },
      },
      {
        start: { x: maxX, y: minY },
        end: { x: maxX, y: maxY },
      },
      {
        start: { x: maxX, y: maxY },
        end: { x: minX, y: maxY },
      },
      {
        start: { x: minX, y: maxY },
        end: { x: minX, y: minY },
      },
    ]
  }

  private getRayProbeDistance(): number {
    const { minX, maxX, minY, maxY } = this.ogSrj.bounds
    return Math.hypot(maxX - minX, maxY - minY) * 2 + this.viaDiameter
  }

  private getRayIntersectionDistance(params: {
    rayStart: Point2D
    rayEnd: Point2D
    segmentStart: Point2D
    segmentEnd: Point2D
  }): number | null {
    const { rayStart, rayEnd, segmentStart, segmentEnd } = params
    if (!doSegmentsIntersect(rayStart, rayEnd, segmentStart, segmentEnd)) {
      return null
    }

    const intersection = getSegmentIntersection(
      rayStart,
      rayEnd,
      segmentStart,
      segmentEnd,
    )

    if (!intersection) {
      return null
    }

    const hitDistance = distance(rayStart, intersection)
    if (hitDistance <= GEOMETRIC_TOLERANCE) {
      return null
    }

    return hitDistance
  }

  private getProjectedFreeSpace(params: {
    sourcePoint: ConnectionPoint
    candidate: Point2D
    sourceLayer: string
    sourceObstacle?: Obstacle
  }): number {
    const { sourcePoint, candidate } = params
    const dx = candidate.x - sourcePoint.x
    const dy = candidate.y - sourcePoint.y

    if (
      Math.abs(dx) <= GEOMETRIC_TOLERANCE ||
      Math.abs(dy) <= GEOMETRIC_TOLERANCE
    ) {
      return this.getProjectedFreeSpaceAlongDirection({
        ...params,
        direction: {
          x: dx,
          y: dy,
        },
        travelDistance: distance(sourcePoint, candidate),
      })
    }

    return Math.min(
      this.getProjectedFreeSpaceAlongDirection({
        ...params,
        direction: {
          x: 0,
          y: Math.sign(dy),
        },
        travelDistance: Math.abs(dy),
      }),
      this.getProjectedFreeSpaceAlongDirection({
        ...params,
        direction: {
          x: Math.sign(dx),
          y: Math.sign(dy),
        },
        travelDistance: distance(sourcePoint, candidate),
      }),
      this.getProjectedFreeSpaceAlongDirection({
        ...params,
        direction: {
          x: Math.sign(dx),
          y: 0,
        },
        travelDistance: Math.abs(dx),
      }),
    )
  }

  private getProjectedFreeSpaceAlongDirection(params: {
    sourcePoint: ConnectionPoint
    candidate: Point2D
    sourceLayer: string
    sourceObstacle?: Obstacle
    direction: Point2D
    travelDistance: number
  }): number {
    const {
      sourcePoint,
      sourceLayer,
      sourceObstacle,
      direction,
      travelDistance,
    } = params
    const directionLength = Math.hypot(direction.x, direction.y)
    if (
      directionLength <= GEOMETRIC_TOLERANCE ||
      travelDistance <= GEOMETRIC_TOLERANCE
    ) {
      return 0
    }

    const probeDistance = this.getRayProbeDistance()
    const directionX = direction.x / directionLength
    const directionY = direction.y / directionLength
    const rayEnd = {
      x: sourcePoint.x + directionX * probeDistance,
      y: sourcePoint.y + directionY * probeDistance,
    }

    let firstHitDistance = Number.POSITIVE_INFINITY

    for (const obstacle of this.ogSrj.obstacles) {
      if (obstacle === sourceObstacle) continue
      if (obstacle.isViaKeepout) continue
      if (!obstacle.layers.includes(sourceLayer)) continue

      for (const segment of obstacleToSegments(obstacle)) {
        const hitDistance = this.getRayIntersectionDistance({
          rayStart: sourcePoint,
          rayEnd,
          segmentStart: segment.start,
          segmentEnd: segment.end,
        })
        if (hitDistance !== null) {
          firstHitDistance = Math.min(firstHitDistance, hitDistance)
        }
      }
    }

    for (const segment of this.getBoardBoundarySegments()) {
      const hitDistance = this.getRayIntersectionDistance({
        rayStart: sourcePoint,
        rayEnd,
        segmentStart: segment.start,
        segmentEnd: segment.end,
      })
      if (hitDistance !== null) {
        firstHitDistance = Math.min(firstHitDistance, hitDistance)
      }
    }

    if (!Number.isFinite(firstHitDistance)) {
      return 0
    }

    return Math.max(0, firstHitDistance - travelDistance)
  }

  private getMinBlockingClearance(params: {
    candidate: Point2D
    connectionNetIds: Set<string>
    sourceZ: number
    targetZ: number
  }): number {
    const { candidate, connectionNetIds, sourceZ, targetZ } = params
    const spanMinZ = this.ogSrj.allowBlindAndBuriedVias
      ? Math.min(sourceZ, targetZ)
      : 0
    const spanMaxZ = this.ogSrj.allowBlindAndBuriedVias
      ? Math.max(sourceZ, targetZ)
      : this.ogSrj.layerCount - 1
    let minClearance = Number.POSITIVE_INFINITY

    for (const obstacle of this.ogSrj.obstacles) {
      if (obstacle.isViaKeepout) continue
      const obstacleZs = this.getObstacleZs(obstacle)
      if (!obstacleZs.some((z) => z >= spanMinZ && z <= spanMaxZ)) {
        continue
      }

      if (obstacle.isCopperPour && !obstacleZs.includes(sourceZ)) {
        continue
      }

      const clearance = pointToBoxDistance(candidate, obstacle) - this.viaRadius
      minClearance = Math.min(minClearance, clearance)

      if (minClearance + GEOMETRIC_TOLERANCE < this.requiredViaToPadClearance) {
        return minClearance
      }
    }

    return minClearance
  }

  private isBlockedByViaKeepout(params: {
    candidate: Point2D
    sourceZ: number
    targetZ: number
  }): boolean {
    const { candidate, sourceZ, targetZ } = params
    const spanMinZ = this.ogSrj.allowBlindAndBuriedVias
      ? Math.min(sourceZ, targetZ)
      : 0
    const spanMaxZ = this.ogSrj.allowBlindAndBuriedVias
      ? Math.max(sourceZ, targetZ)
      : this.ogSrj.layerCount - 1

    for (const keepout of this.viaKeepoutObstacles) {
      const keepoutZs = this.getObstacleZs(keepout)
      if (!keepoutZs.some((z) => z >= spanMinZ && z <= spanMaxZ)) {
        continue
      }
      if (
        pointToBoxDistance(candidate, keepout) - this.viaRadius <=
        GEOMETRIC_TOLERANCE
      ) {
        return true
      }
    }

    return false
  }

  private getMinPlacedEscapeViaClearance(candidate: Point2D): number {
    let minClearance = Number.POSITIVE_INFINITY
    for (const existingEscapeVia of this.createdEscapeVias) {
      const clearance =
        distance(candidate, existingEscapeVia) - this.viaDiameter
      minClearance = Math.min(minClearance, clearance)
      if (minClearance + GEOMETRIC_TOLERANCE < this.obstacleMargin) {
        return minClearance
      }
    }
    return minClearance
  }

  private selectPointOwner(params: {
    point: ConnectionPoint
    groupConnections: SimpleRouteConnection[]
    matchingCopperPours: Obstacle[]
  }): PointOwner | null {
    const { point, groupConnections, matchingCopperPours } = params
    const pointKey = getPointKey(point)

    const owners = groupConnections
      .map((connection) => ({
        connection,
        pointIndex: connection.pointsToConnect.findIndex(
          (candidatePoint) => getPointKey(candidatePoint) === pointKey,
        ),
      }))
      .filter(
        (candidate): candidate is PointOwner => candidate.pointIndex !== -1,
      )

    if (owners.length === 0) {
      return null
    }

    owners.sort((a, b) => {
      const aDirectMatch = matchingCopperPours.some((obstacle) =>
        this.obstacleMatchesConnectionNet(
          obstacle,
          this.getConnectionNetIds(a.connection),
        ),
      )
      const bDirectMatch = matchingCopperPours.some((obstacle) =>
        this.obstacleMatchesConnectionNet(
          obstacle,
          this.getConnectionNetIds(b.connection),
        ),
      )

      if (aDirectMatch !== bDirectMatch) {
        return aDirectMatch ? -1 : 1
      }

      return a.pointIndex - b.pointIndex
    })

    return owners[0]!
  }

  private findBestEscapeViaCandidate(params: {
    connection: SimpleRouteConnection
    point: ConnectionPoint
    pointIndex: number
    matchingCopperPours: Obstacle[]
    connectedPourRepresentatives: Map<Obstacle, Obstacle>
    connectionNetIds: Set<string>
    sourceObstacle?: Obstacle
  }): EscapeViaCandidate | null {
    const {
      connection,
      point,
      pointIndex,
      matchingCopperPours,
      connectedPourRepresentatives,
      connectionNetIds,
      sourceObstacle: sourceObstacleOverride,
    } = params

    if (!isSingleLayerConnectionPoint(point)) {
      return null
    }

    const sourceLayer = point.layer
    const sourceZ = mapLayerNameToZ(sourceLayer, this.ogSrj.layerCount)
    const sourceObstacle =
      sourceObstacleOverride ??
      this.selectSourceObstacle({
        point,
        sourceLayer,
        connectionNetIds,
      })
    const candidates = this.getCandidatePositions(point, sourceObstacle)

    let bestCandidate: EscapeViaCandidate | null = null

    for (const copperPour of matchingCopperPours) {
      const targetLayer = copperPour.layers[0]
      if (!targetLayer || targetLayer === sourceLayer) continue

      const targetZ = mapLayerNameToZ(targetLayer, this.ogSrj.layerCount)
      const representativePour = connectedPourRepresentatives.get(copperPour)
      if (!representativePour) {
        throw new Error("Missing connected copper pour region")
      }
      const targetPourKey = getObstacleKey(representativePour)

      for (const candidate of candidates) {
        if (!this.isInsideBoard(candidate)) continue
        if (!isPointInRect(candidate, copperPour)) continue
        if (
          this.isBlockedByViaKeepout({
            candidate,
            sourceZ,
            targetZ,
          })
        ) {
          continue
        }
        if (
          !this.hasClearEscapePath({
            sourcePoint: point,
            candidate,
            sourceLayer,
            sourceObstacle,
          })
        ) {
          continue
        }

        const minClearance = this.getMinBlockingClearance({
          candidate,
          connectionNetIds,
          sourceZ,
          targetZ,
        })
        if (
          minClearance + GEOMETRIC_TOLERANCE <
          this.requiredViaToPadClearance
        ) {
          continue
        }
        const minPlacedEscapeViaClearance =
          this.getMinPlacedEscapeViaClearance(candidate)
        if (
          minPlacedEscapeViaClearance + GEOMETRIC_TOLERANCE <
          this.obstacleMargin
        ) {
          continue
        }
        const projectedFreeSpace = this.getProjectedFreeSpace({
          sourcePoint: point,
          candidate,
          sourceLayer,
          sourceObstacle,
        })
        const cappedProjectedFreeSpace = Math.min(
          projectedFreeSpace,
          MAX_PROJECTED_FREE_SPACE_BONUS,
        )
        const distanceToCandidate = distance(point, candidate)

        const score =
          minClearance * 100 -
          distanceToCandidate -
          Math.abs(targetZ - sourceZ) * 0.5 +
          cappedProjectedFreeSpace * 2 +
          (Number.isFinite(minPlacedEscapeViaClearance)
            ? Math.min(
                minPlacedEscapeViaClearance,
                this.requiredViaToViaClearance,
              ) * 10
            : 0)

        if (!bestCandidate || score > bestCandidate.score) {
          bestCandidate = {
            pointId: `${ESCAPE_POINT_ID_PREFIX}${connection.name}:${point.pointId ?? `p${pointIndex}`}:${targetLayer}:${this.nextEscapeViaIndex++}`,
            x: candidate.x,
            y: candidate.y,
            connectionName: connection.name,
            rootConnectionName:
              connection.__rootConnectionNames?.[0] ?? connection.name,
            sourcePointIndex: pointIndex,
            sourcePointId: point.pointId,
            sourceLayer,
            targetLayer,
            targetPourKey,
            score,
          }
        }
      }
    }

    return bestCandidate
  }

  private buildPointPlacementPlans(params: {
    mergedConnection: SimpleRouteConnection
    groupConnections: SimpleRouteConnection[]
    matchingCopperPours: Obstacle[]
    connectionNetIds: Set<string>
  }): PointPlacementPlan[] {
    const {
      mergedConnection,
      groupConnections,
      matchingCopperPours,
      connectionNetIds,
    } = params

    const pointPlacementPlans: PointPlacementPlan[] = []

    for (const point of mergedConnection.pointsToConnect) {
      const pointOwner = this.selectPointOwner({
        point,
        groupConnections,
        matchingCopperPours,
      })
      if (!pointOwner) continue

      const sourceObstacle = isSingleLayerConnectionPoint(point)
        ? this.selectSourceObstacle({
            point,
            sourceLayer: point.layer,
            connectionNetIds,
          })
        : undefined
      const candidateCount = isSingleLayerConnectionPoint(point)
        ? this.getCandidatePositions(point, sourceObstacle).length
        : 0

      pointPlacementPlans.push({
        point,
        pointOwner,
        sourceObstacle,
        candidateCount,
      })
    }

    return pointPlacementPlans.sort((a, b) => {
      if (a.candidateCount !== b.candidateCount) {
        return a.candidateCount - b.candidateCount
      }

      const aArea =
        (a.sourceObstacle?.width ?? 0) * (a.sourceObstacle?.height ?? 0)
      const bArea =
        (b.sourceObstacle?.width ?? 0) * (b.sourceObstacle?.height ?? 0)
      if (aArea !== bArea) {
        return aArea - bArea
      }

      return a.pointOwner.pointIndex - b.pointOwner.pointIndex
    })
  }

  /**
   * Reuses copper at a terminal, or a via on a trace physically connected to
   * that terminal. Positions are board XY points in mm (+X right, +Y up).
   * Net membership alone does not prove that a remote via reaches the point.
   */
  private getExistingPlaneAccesses(params: {
    point: ConnectionPoint
    connectionNetIds: Set<string>
    matchingCopperPours: Obstacle[]
  }): Obstacle[] {
    const { point, connectionNetIds, matchingCopperPours } = params
    if (!point.pointId) return []
    const pointIds = new Set([point.pointId, point.pcb_port_id])
    const pointLayers = getConnectionPointLayers(point)
    const accessiblePours = new Set<Obstacle>()

    for (const obstacle of this.ogSrj.obstacles) {
      if (
        obstacle.isCopperPour ||
        obstacle.isNonPlatedHole ||
        obstacle.isViaKeepout ||
        obstacle.shape !== "circle" ||
        !pointMatches(point, obstacle.center) ||
        !pointLayers.some((layer) => obstacle.layers.includes(layer)) ||
        !obstacle.connectedTo.some(
          (id) => pointIds.has(id) || connectionNetIds.has(id),
        )
      ) {
        continue
      }
      for (const pour of matchingCopperPours) {
        if (
          pour.layers.some((layer) => obstacle.layers.includes(layer)) &&
          isPointInRect(obstacle.center, pour)
        ) {
          accessiblePours.add(pour)
        }
      }
    }

    for (const trace of this.ogSrj.traces ?? []) {
      const physicallyConnected = Array.from(pointIds).some(
        (id) =>
          id !== undefined &&
          areIdsInitiallyConnected(
            this.initiallyConnectedMap,
            id,
            trace.pcb_trace_id,
          ),
      )
      const sameNet = this.connMap.areIdsConnected(
        point.pointId,
        trace.pcb_trace_id,
      )
      if (!physicallyConnected && !sameNet) continue

      for (const via of trace.route) {
        if (via.route_type !== "via") continue
        const layers =
          via.layers ??
          this.getViaSpanLayers(via.from_layer, via.to_layer).layers
        if (
          !physicallyConnected &&
          (!pointMatches(point, via) ||
            !pointLayers.some((layer) => layers.includes(layer)))
        ) {
          continue
        }
        for (const pour of matchingCopperPours) {
          if (
            pour.layers.some((layer) => layers.includes(layer)) &&
            isPointInRect(via, pour)
          ) {
            accessiblePours.add(pour)
          }
        }
      }
    }

    return Array.from(accessiblePours)
  }

  _step() {
    const copperPours = this.ogSrj.obstacles.filter(
      (obstacle) => obstacle.isCopperPour,
    )
    const originalConnections = this.ogSrj.connections
    const newConnections = originalConnections.map((connection) =>
      structuredClone(connection),
    )
    const clonedConnectionByName = new Map(
      newConnections.map((connection) => [connection.name, connection]),
    )
    const newObstacles = structuredClone(this.ogSrj.obstacles)
    const mergedConnections = mergeConnections([...originalConnections])

    for (const mergedConnection of mergedConnections) {
      const mergedRootConnectionNames = new Set(
        mergedConnection.__rootConnectionNames ?? [mergedConnection.name],
      )
      const groupConnections = originalConnections.filter((connection) => {
        const rootConnectionNames = connection.__rootConnectionNames ?? [
          connection.name,
        ]
        return rootConnectionNames.some((name) =>
          mergedRootConnectionNames.has(name),
        )
      })

      if (groupConnections.length === 0) {
        continue
      }

      const connectionNetIds = new Set<string>()
      for (const groupConnection of groupConnections) {
        for (const netId of this.getConnectionNetIds(groupConnection)) {
          connectionNetIds.add(netId)
        }
      }

      const matchingCopperPours = copperPours.filter((obstacle) =>
        this.obstacleMatchesConnectionNet(obstacle, connectionNetIds),
      )
      if (matchingCopperPours.length === 0) {
        continue
      }
      const connectedPourRepresentatives =
        getConnectedCopperPourRepresentatives(matchingCopperPours)

      const groupedEscapePointIds = new Map<string, string[]>()
      const representativeConnectionNameByPourKey = new Map<string, string>()
      const pointPlacementPlans = this.buildPointPlacementPlans({
        mergedConnection,
        groupConnections,
        matchingCopperPours,
        connectionNetIds,
      })

      for (const { point, pointOwner, sourceObstacle } of pointPlacementPlans) {
        const existingPlaneAccesses = this.getExistingPlaneAccesses({
          point,
          connectionNetIds,
          matchingCopperPours,
        })
        if (existingPlaneAccesses.length > 0) {
          for (const pour of existingPlaneAccesses) {
            const representativePour = connectedPourRepresentatives.get(pour)
            if (!representativePour) {
              throw new Error("Missing connected copper pour region")
            }
            const pourKey = getObstacleKey(representativePour)
            const pointIds = groupedEscapePointIds.get(pourKey)
            if (pointIds) {
              pointIds.push(point.pointId!)
            } else {
              groupedEscapePointIds.set(pourKey, [point.pointId!])
            }
            if (!representativeConnectionNameByPourKey.has(pourKey)) {
              representativeConnectionNameByPourKey.set(
                pourKey,
                pointOwner.connection.name,
              )
            }
          }
          continue
        }

        const escapeViaCandidate = this.findBestEscapeViaCandidate({
          connection: pointOwner.connection,
          point,
          pointIndex: pointOwner.pointIndex,
          matchingCopperPours,
          connectedPourRepresentatives,
          connectionNetIds,
          sourceObstacle,
        })

        if (!escapeViaCandidate) continue

        const clonedConnection = clonedConnectionByName.get(
          pointOwner.connection.name,
        )
        if (!clonedConnection) continue

        const alreadyExists = clonedConnection.pointsToConnect.some(
          (existing) =>
            isSingleLayerConnectionPoint(existing) &&
            existing.layer === escapeViaCandidate.sourceLayer &&
            pointMatches(existing, escapeViaCandidate),
        )
        if (alreadyExists) continue

        clonedConnection.pointsToConnect.push({
          x: escapeViaCandidate.x,
          y: escapeViaCandidate.y,
          layer: escapeViaCandidate.sourceLayer,
          pointId: escapeViaCandidate.pointId,
          terminalVia: {
            toLayer: escapeViaCandidate.targetLayer,
            viaDiameter: this.viaDiameter,
          },
        } satisfies ConnectionPoint)
        this.escapeViaMetadataByPointId.set(
          escapeViaCandidate.pointId,
          escapeViaCandidate,
        )
        this.createdEscapeVias.push(escapeViaCandidate)
        newObstacles.push(
          this.createEscapeViaObstacle({
            escapeVia: escapeViaCandidate,
            connectionNetIds: this.getConnectionNetIds(pointOwner.connection),
          }),
        )

        const pointIds = groupedEscapePointIds.get(
          escapeViaCandidate.targetPourKey,
        )
        if (pointIds) {
          pointIds.push(escapeViaCandidate.pointId)
        } else {
          groupedEscapePointIds.set(escapeViaCandidate.targetPourKey, [
            escapeViaCandidate.pointId,
          ])
        }

        if (
          !representativeConnectionNameByPourKey.has(
            escapeViaCandidate.targetPourKey,
          )
        ) {
          representativeConnectionNameByPourKey.set(
            escapeViaCandidate.targetPourKey,
            pointOwner.connection.name,
          )
        }
      }

      for (const [targetPourKey, pointIds] of groupedEscapePointIds.entries()) {
        if (pointIds.length <= 1) continue

        const representativeConnectionName =
          representativeConnectionNameByPourKey.get(targetPourKey)
        if (!representativeConnectionName) continue

        const representativeConnection = clonedConnectionByName.get(
          representativeConnectionName,
        )
        if (!representativeConnection) continue

        representativeConnection.externallyConnectedPointIds = [
          ...(representativeConnection.externallyConnectedPointIds ?? []),
          pointIds,
        ]
      }
    }

    this.outputSrj = {
      ...structuredClone(this.ogSrj),
      connections: newConnections,
      obstacles: newObstacles,
    }
    this.solved = true
  }

  getOutputSimpleRouteJson(): SimpleRouteJson {
    return structuredClone(this.outputSrj)
  }

  getEscapeViaMetadataByPointId(): Map<string, EscapeViaMetadata> {
    return new Map(this.escapeViaMetadataByPointId)
  }

  override visualize(): GraphicsObject {
    return {
      title: "Escape Via Location Solver",
      points: this.outputSrj.connections.flatMap((connection) =>
        connection.pointsToConnect.map((point) => ({
          x: point.x,
          y: point.y,
          color:
            point.pointId?.startsWith(ESCAPE_POINT_ID_PREFIX) === true
              ? "#0f766e"
              : "#dc2626",
          label:
            point.pointId?.startsWith(ESCAPE_POINT_ID_PREFIX) === true
              ? `${connection.name}\nescape via`
              : connection.name,
        })),
      ),
      lines: this.createdEscapeVias.map((escapeVia) => {
        const sourcePoint =
          this.outputSrj.connections.find(
            (connection) => connection.name === escapeVia.connectionName,
          )?.pointsToConnect[escapeVia.sourcePointIndex] ?? null

        return {
          points: sourcePoint
            ? [
                { x: sourcePoint.x, y: sourcePoint.y },
                { x: escapeVia.x, y: escapeVia.y },
              ]
            : [{ x: escapeVia.x, y: escapeVia.y }],
          strokeColor: "#0f766e",
        }
      }),
      circles: this.createdEscapeVias.map((escapeVia) => ({
        center: { x: escapeVia.x, y: escapeVia.y },
        radius: this.viaRadius,
        strokeColor: "#0f766e",
        label: `${escapeVia.connectionName}\n${escapeVia.targetLayer}`,
      })),
      rects: this.outputSrj.obstacles
        .filter((obstacle) => !obstacle.isCopperPour)
        .map((obstacle) => ({
          ...obstacle,
          fill: "rgba(220,38,38,0.12)",
        })),
    }
  }
}
