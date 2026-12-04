import { SingleHighDensityRouteSolver } from "./SingleHighDensityRouteSolver"
import { Node } from "lib/data-structures/SingleRouteCandidatePriorityQueue"

const CLOSEST_FUTURE_POINT_CACHE_SLOTS = 2048
const CLOSEST_FUTURE_POINT_CACHE_MASK = CLOSEST_FUTURE_POINT_CACHE_SLOTS - 1
const FUTURE_VIA_CLEARANCE_CACHE_SLOTS = 1024
const FUTURE_VIA_CLEARANCE_CACHE_MASK = FUTURE_VIA_CLEARANCE_CACHE_SLOTS - 1

export class SingleHighDensityRouteSolver6_VertHorzLayer_FutureCost extends SingleHighDensityRouteSolver {
  FUTURE_CONNECTION_PROX_TRACE_PENALTY_FACTOR = 2
  FUTURE_CONNECTION_PROX_VIA_PENALTY_FACTOR = 1
  FUTURE_CONNECTION_PROXIMITY_VD = 10
  MISALIGNED_DIST_PENALTY_FACTOR = 5
  VIA_PENALTY_FACTOR_2 = 1
  FLIP_TRACE_ALIGNMENT_DIRECTION = false
  FUTURE_CONNECTION_VIA_TRACE_CLEARANCE = 0.1
  futureConnectionPoints: Array<{ x: number; y: number; z: number }>
  futureConnectionSegmentsCache: FutureConnectionSegment[] | null = null
  private readonly closestFuturePointCacheCoordinates = new Float64Array(
    CLOSEST_FUTURE_POINT_CACHE_SLOTS * 4,
  )
  private readonly closestFuturePointCacheIndices = new Int32Array(
    CLOSEST_FUTURE_POINT_CACHE_SLOTS,
  ).fill(-2)
  private readonly closestFuturePointCacheRawDistances = new Float64Array(
    CLOSEST_FUTURE_POINT_CACHE_SLOTS,
  )
  private cachedFutureConnectionPoints?: typeof this.futureConnectionPoints
  private cachedFutureConnectionPointCount = 0
  private lastClosestFuturePoint: { x: number; y: number; z: number } | null =
    null
  private lastClosestFuturePointX = Number.NaN
  private lastClosestFuturePointY = Number.NaN
  private lastClosestFuturePointRawDist = Number.NaN
  private readonly futureViaClearanceCoords = new Float64Array(
    FUTURE_VIA_CLEARANCE_CACHE_SLOTS * 2,
  )
  private readonly futureViaClearanceResults = new Int8Array(
    FUTURE_VIA_CLEARANCE_CACHE_SLOTS,
  ).fill(-1)
  private cachedFutureViaMinDist = Number.NaN
  private cachedFutureViaSegments: FutureConnectionSegment[] | null = null

  constructor(
    opts: ConstructorParameters<typeof SingleHighDensityRouteSolver>[0],
  ) {
    super({
      ...opts,
      nearbySegmentClearance:
        opts.nearbySegmentClearance ??
        (opts.traceThickness ?? 0.15) / 2 + (opts.obstacleMargin ?? 0.15),
    })
    for (const key in opts.hyperParameters) {
      // @ts-ignore
      this[key] = opts.hyperParameters[key]
    }

    // Ratio of available space determines via penalty
    const viasThatCanFitHorz = this.boundsSize.width / this.viaDiameter
    // Avoid division by zero when there are no routes
    const routeCount = Math.max(1, this.numRoutes)
    this.VIA_PENALTY_FACTOR =
      0.3 * (viasThatCanFitHorz / routeCount) * this.VIA_PENALTY_FACTOR_2
    this.futureConnectionPoints = this.futureConnections.flatMap(
      (connection) => connection.points,
    )
  }

  protected override hasNativePlanarObstacleChecks(): boolean {
    return (
      this.isNodeTooCloseToObstacle ===
        SingleHighDensityRouteSolver6_VertHorzLayer_FutureCost.prototype
          .isNodeTooCloseToObstacle &&
      this.doesPathToParentIntersectObstacle ===
        SingleHighDensityRouteSolver.prototype.doesPathToParentIntersectObstacle
    )
  }

  getClosestFutureConnectionPoint(node: Node, precomputedNodeKey?: number) {
    if (
      this.cachedFutureConnectionPoints !== this.futureConnectionPoints ||
      this.cachedFutureConnectionPointCount !==
        this.futureConnectionPoints.length
    ) {
      this.closestFuturePointCacheIndices.fill(-2)
      this.cachedFutureConnectionPoints = this.futureConnectionPoints
      this.cachedFutureConnectionPointCount = this.futureConnectionPoints.length
    }
    if (this.futureConnectionPoints.length === 0) {
      this.lastClosestFuturePoint = null
      return null
    }
    const pointKey = precomputedNodeKey ?? this.getNodeKey(node)
    const cacheSlot = Number.isSafeInteger(pointKey)
      ? pointKey & CLOSEST_FUTURE_POINT_CACHE_MASK
      : -1
    const coordinateIndex = cacheSlot * 4
    const viaPenaltyDistance = this.viaPenaltyDistance
    // Rounded grid keys can alias coordinates or layers outside the grid.
    // Verify the exact query and layer penalty before reusing a selection.
    if (cacheSlot >= 0) {
      const cachedPointIndex = this.closestFuturePointCacheIndices[cacheSlot]!
      if (
        cachedPointIndex >= -1 &&
        this.closestFuturePointCacheCoordinates[coordinateIndex] === node.x &&
        this.closestFuturePointCacheCoordinates[coordinateIndex + 1] ===
          node.y &&
        this.closestFuturePointCacheCoordinates[coordinateIndex + 2] ===
          node.z &&
        this.closestFuturePointCacheCoordinates[coordinateIndex + 3] ===
          viaPenaltyDistance
      ) {
        const hitPoint =
          cachedPointIndex === -1
            ? null
            : (this.futureConnectionPoints[cachedPointIndex] ?? null)
        this.lastClosestFuturePoint = hitPoint
        this.lastClosestFuturePointX = node.x
        this.lastClosestFuturePointY = node.y
        this.lastClosestFuturePointRawDist =
          this.closestFuturePointCacheRawDistances[cacheSlot]!
        return hitPoint
      }
    }
    let minDist = Infinity
    let closestPoint: { x: number; y: number; z: number } | null = null
    let closestPointIndex = -1
    let closestRawDist = Infinity
    let pointIndex = 0
    const nodeX = node.x
    const nodeY = node.y
    const nodeZ = node.z

    for (const point of this.futureConnectionPoints) {
      const penalty = nodeZ !== point.z ? viaPenaltyDistance : 0
      if (penalty >= minDist) {
        pointIndex++
        continue
      }
      const dx = nodeX - point.x
      const dy = nodeY - point.y
      const remaining = minDist - penalty
      if (
        remaining < Infinity &&
        (Math.abs(dx) > remaining || Math.abs(dy) > remaining)
      ) {
        pointIndex++
        continue
      }
      const dSq = dx * dx + dy * dy
      if (remaining < Infinity) {
        const bound = remaining * 1.000000001
        if (dSq > bound * bound) {
          pointIndex++
          continue
        }
      }
      const rawDist = Math.sqrt(dSq)
      const dist = rawDist + penalty
      if (dist < minDist) {
        minDist = dist
        closestPoint = point
        closestPointIndex = pointIndex
        closestRawDist = rawDist
      }
      pointIndex++
    }

    // A fixed workspace avoids retaining every explored coordinate in large
    // portfolio searches. Colliding slots simply perform the original scan.
    if (cacheSlot >= 0) {
      this.closestFuturePointCacheCoordinates[coordinateIndex] = nodeX
      this.closestFuturePointCacheCoordinates[coordinateIndex + 1] = nodeY
      this.closestFuturePointCacheCoordinates[coordinateIndex + 2] = nodeZ
      this.closestFuturePointCacheCoordinates[coordinateIndex + 3] =
        viaPenaltyDistance
      this.closestFuturePointCacheIndices[cacheSlot] = closestPointIndex
      this.closestFuturePointCacheRawDistances[cacheSlot] = closestRawDist
    }
    this.lastClosestFuturePoint = closestPoint
    this.lastClosestFuturePointX = nodeX
    this.lastClosestFuturePointY = nodeY
    this.lastClosestFuturePointRawDist = closestRawDist
    return closestPoint
  }

  getFutureConnectionSegments() {
    if (this.futureConnectionSegmentsCache) {
      return this.futureConnectionSegmentsCache
    }
    const segments: FutureConnectionSegment[] = []

    for (const futureConnection of this.futureConnections) {
      const isConnected =
        futureConnection.connectionName === this.connectionName ||
        (this.connMap?.areIdsConnected?.(
          this.connectionName,
          futureConnection.connectionName,
        ) ??
          false)
      if (isConnected) continue

      const [start, ...rest] = futureConnection.points
      if (!start) continue

      for (const end of rest) {
        const deltaX = end.x - start.x
        const deltaY = end.y - start.y
        if (Math.abs(deltaX) < 1e-9 && Math.abs(deltaY) < 1e-9) {
          continue
        }
        segments.push({
          connectionName: futureConnection.connectionName,
          start,
          end,
          minX: Math.min(start.x, end.x),
          minY: Math.min(start.y, end.y),
          maxX: Math.max(start.x, end.x),
          maxY: Math.max(start.y, end.y),
          deltaX,
          deltaY,
          lengthSquared: deltaX * deltaX + deltaY * deltaY,
        })
      }
    }

    this.futureConnectionSegmentsCache = segments
    return segments
  }

  isViaTooCloseToFutureConnectionTrace(node: Node): boolean {
    const segments = this.getFutureConnectionSegments()
    if (segments.length === 0) return false
    const minCenterlineDistance =
      this.viaDiameter / 2 +
      this.traceThickness / 2 +
      this.FUTURE_CONNECTION_VIA_TRACE_CLEARANCE

    let cacheSlot = -1
    if (this.gridWidth !== undefined) {
      if (
        this.cachedFutureViaMinDist !== minCenterlineDistance ||
        this.cachedFutureViaSegments !== segments
      ) {
        this.futureViaClearanceResults.fill(-1)
        this.cachedFutureViaMinDist = minCenterlineDistance
        this.cachedFutureViaSegments = segments
      }
      const xIndex = Math.round(node.x / this.cellStep) - this.gridMinXIndex
      const yIndex = Math.round(node.y / this.cellStep) - this.gridMinYIndex
      const xyKey = yIndex * this.gridWidth + xIndex
      if (Number.isSafeInteger(xyKey)) {
        cacheSlot = xyKey & FUTURE_VIA_CLEARANCE_CACHE_MASK
        const cached = this.futureViaClearanceResults[cacheSlot]!
        if (cached >= 0) {
          const coordIndex = cacheSlot * 2
          if (
            this.futureViaClearanceCoords[coordIndex] === node.x &&
            this.futureViaClearanceCoords[coordIndex + 1] === node.y
          ) {
            return cached === 1
          }
        }
      }
    }

    const nodeX = node.x
    const nodeY = node.y
    const minXLimit = nodeX - minCenterlineDistance
    const maxXLimit = nodeX + minCenterlineDistance
    const minYLimit = nodeY - minCenterlineDistance
    const maxYLimit = nodeY + minCenterlineDistance
    let tooClose = false
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i]!
      if (
        maxXLimit < segment.minX ||
        minXLimit > segment.maxX ||
        maxYLimit < segment.minY ||
        minYLimit > segment.maxY
      ) {
        continue
      }
      const start = segment.start
      let projX = start.x
      let projY = start.y
      if (segment.lengthSquared !== 0) {
        let t =
          ((nodeX - start.x) * segment.deltaX +
            (nodeY - start.y) * segment.deltaY) /
          segment.lengthSquared
        t = Math.max(0, Math.min(1, t))
        projX = start.x + t * segment.deltaX
        projY = start.y + t * segment.deltaY
      }
      const dx = nodeX - projX
      const dy = nodeY - projY
      if (Math.sqrt(dx * dx + dy * dy) < minCenterlineDistance) {
        tooClose = true
        break
      }
    }

    if (cacheSlot >= 0) {
      const coordIndex = cacheSlot * 2
      this.futureViaClearanceCoords[coordIndex] = nodeX
      this.futureViaClearanceCoords[coordIndex + 1] = nodeY
      this.futureViaClearanceResults[cacheSlot] = tooClose ? 1 : 0
    }
    return tooClose
  }

  override isNodeTooCloseToObstacle(
    node: Node,
    margin?: number,
    isVia?: boolean,
    planarObstacleQuery?: Parameters<
      SingleHighDensityRouteSolver["isNodeTooCloseToObstacle"]
    >[3],
  ) {
    if (
      super.isNodeTooCloseToObstacle(node, margin, isVia, planarObstacleQuery)
    ) {
      return true
    }

    if (isVia && this.isViaTooCloseToFutureConnectionTrace(node)) {
      return true
    }

    return false
  }

  /**
   * Rapidly approaches 0 as the goal distance approaches 0
   */
  diminishCloseToGoal(node: Node) {
    const dx = node.x - this.B.x
    const dy = node.y - this.B.y
    const goalDist = Math.sqrt(dx * dx + dy * dy)
    return 1 - Math.exp((-goalDist / this.straightLineDistance) * 5)
  }

  getFutureConnectionPenalty(
    node: Node,
    isVia: boolean,
    precomputedGoalDist?: number,
    precomputedNodeKey?: number,
  ): number {
    const closestFuturePoint = this.getClosestFutureConnectionPoint(
      node,
      precomputedNodeKey,
    )
    if (!closestFuturePoint) return 0
    const goalDist =
      precomputedGoalDist ??
      Math.sqrt((node.x - this.B.x) ** 2 + (node.y - this.B.y) ** 2)
    const distToFuturePoint =
      this.lastClosestFuturePoint === closestFuturePoint &&
      this.lastClosestFuturePointX === node.x &&
      this.lastClosestFuturePointY === node.y
        ? this.lastClosestFuturePointRawDist
        : Math.sqrt(
            (node.x - closestFuturePoint.x) ** 2 +
              (node.y - closestFuturePoint.y) ** 2,
          )
    if (goalDist <= distToFuturePoint) return 0
    const maxDist = this.viaDiameter * this.FUTURE_CONNECTION_PROXIMITY_VD
    const distRatio = distToFuturePoint / maxDist
    const maxPenalty = isVia
      ? this.straightLineDistance *
        this.FUTURE_CONNECTION_PROX_VIA_PENALTY_FACTOR
      : this.straightLineDistance *
        this.FUTURE_CONNECTION_PROX_TRACE_PENALTY_FACTOR
    return maxPenalty * Math.exp(-distRatio * 5)
  }

  computeH(node: Node) {
    const goalDx = node.x - this.B.x
    const goalDy = node.y - this.B.y
    const rawGoalDist = Math.sqrt(goalDx * goalDx + goalDy * goalDy)
    const goalDist = rawGoalDist ** 1.6

    // Base cost from original function
    const baseCost =
      goalDist + (node.z !== this.B.z ? this.viaPenaltyDistance : 0)

    return (
      baseCost +
      this.getFutureConnectionPenalty(
        node,
        node.z !== node.parent?.z,
        rawGoalDist,
      )
    )
  }

  computeG(node: Node) {
    const parent = node.parent!
    const dx = Math.abs(node.x - parent.x)
    const dy = Math.abs(node.y - parent.y)
    const dist = Math.sqrt(dx * dx + dy * dy)

    // Even layers (0, 2, ...) prefer horizontal, odd layers (1, 3, ...) prefer vertical
    const isEvenLayer = node.z % 2 === 0
    const misalignedDist = !this.FLIP_TRACE_ALIGNMENT_DIRECTION
      ? isEvenLayer
        ? dy
        : dx
      : isEvenLayer
        ? dx
        : dy

    // Base cost from original function
    const baseCost =
      (parent?.g ?? 0) +
      (node.z === parent?.z ? 0 : this.viaPenaltyDistance) +
      dist +
      misalignedDist * this.MISALIGNED_DIST_PENALTY_FACTOR

    return (
      baseCost + this.getFutureConnectionPenalty(node, node.z !== parent?.z)
    )
  }

  override setNodeCosts(node: Node, nodeKey?: number) {
    const parent = node.parent!
    const isVia = node.z !== parent?.z
    const viaPenaltyDistance = this.viaPenaltyDistance
    let baseG: number
    if (isVia && node.x === parent.x && node.y === parent.y) {
      baseG = (parent?.g ?? 0) + viaPenaltyDistance
    } else {
      const dx = Math.abs(node.x - parent.x)
      const dy = Math.abs(node.y - parent.y)
      const dist = dx === 0 ? dy : dy === 0 ? dx : Math.sqrt(dx * dx + dy * dy)
      const isEvenLayer = node.z % 2 === 0
      const misalignedDist = !this.FLIP_TRACE_ALIGNMENT_DIRECTION
        ? isEvenLayer
          ? dy
          : dx
        : isEvenLayer
          ? dx
          : dy
      baseG =
        (parent?.g ?? 0) +
        (isVia ? viaPenaltyDistance : 0) +
        dist +
        misalignedDist * this.MISALIGNED_DIST_PENALTY_FACTOR
    }

    const goalDx = node.x - this.B.x
    const goalDy = node.y - this.B.y
    const rawGoalDist = Math.sqrt(goalDx * goalDx + goalDy * goalDy)
    const goalDist = rawGoalDist ** 1.6
    const baseH = goalDist + (node.z !== this.B.z ? viaPenaltyDistance : 0)
    const futureConnectionPenalty = this.getFutureConnectionPenalty(
      node,
      isVia,
      rawGoalDist,
      nodeKey,
    )

    node.g = baseG + futureConnectionPenalty
    node.h = baseH + futureConnectionPenalty
    node.f = this.computeF(node.g, node.h)
  }
}

type FutureConnectionSegment = {
  connectionName: string
  start: { x: number; y: number; z: number }
  end: { x: number; y: number; z: number }
  minX: number
  minY: number
  maxX: number
  maxY: number
  deltaX: number
  deltaY: number
  lengthSquared: number
}
