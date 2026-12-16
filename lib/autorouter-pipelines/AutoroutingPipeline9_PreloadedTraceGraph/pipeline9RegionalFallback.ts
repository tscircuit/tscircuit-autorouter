import type {
  HighDensityRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import {
  BOUNDARY_COORDINATE_TOLERANCE_MM,
  classifyPointInBounds,
} from "lib/utils/classifyPointInBounds"
import type { PreloadedHighDensityRoute } from "./convertPreloadedTraceToHdRoutes"

type RoutePoint = HighDensityRoute["route"][number]

type NodeBounds = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

type RouteLocation = {
  segmentIndex: number
  point: RoutePoint
}

type FixedRouteSlice = {
  sourceRoute: PreloadedHighDensityRoute
  start: RouteLocation
  end: RouteLocation
}

export type FixedRouteSection = {
  sourceRoutes: PreloadedHighDensityRoute[]
  start: RouteLocation
  end: RouteLocation
}

export type RegionalFallbackProblem = {
  nodeWithPortPoints: NodeWithPortPoints
  fixedRouteSectionsByConnectionName: Map<string, FixedRouteSection>
  fixedObstacleRoutes: PreloadedHighDensityRoute[]
}

const POINT_EPSILON = 1e-9
const REPLACEMENT_ENDPOINT_STRICT_TOLERANCE_MM = 1e-4

const getPointDistance = (a: RoutePoint, b: RoutePoint): number =>
  Math.hypot(a.x - b.x, a.y - b.y)

const getRouteLength = (points: readonly RoutePoint[]): number => {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += getPointDistance(points[i - 1]!, points[i]!)
  }
  return total
}

const getDirectSpanScore = (
  route: HighDensityRoute,
  section: FixedRouteSection,
  endpointTolerance: number,
): number | null => {
  const first = route.route[0]
  const last = route.route.at(-1)
  if (!first || !last) return null

  let bestEndpointError = Number.POSITIVE_INFINITY
  if (first.z === section.start.point.z && last.z === section.end.point.z) {
    const startDist = getPointDistance(first, section.start.point)
    const endDist = getPointDistance(last, section.end.point)
    if (startDist <= endpointTolerance && endDist <= endpointTolerance) {
      bestEndpointError = Math.min(bestEndpointError, startDist + endDist)
    }
  }
  if (first.z === section.end.point.z && last.z === section.start.point.z) {
    const startDist = getPointDistance(last, section.start.point)
    const endDist = getPointDistance(first, section.end.point)
    if (startDist <= endpointTolerance && endDist <= endpointTolerance) {
      bestEndpointError = Math.min(bestEndpointError, startDist + endDist)
    }
  }

  return Number.isFinite(bestEndpointError) ? bestEndpointError : null
}

const selectDirectReplacementRoute = (
  section: FixedRouteSection,
  routes: readonly HighDensityRoute[],
  endpointTolerance: number,
): HighDensityRoute | null => {
  let bestRoute: HighDensityRoute | null = null
  let bestScore = Number.POSITIVE_INFINITY
  let bestLength = Number.POSITIVE_INFINITY
  let bestViaCount = Number.POSITIVE_INFINITY

  for (const route of routes) {
    const score = getDirectSpanScore(route, section, endpointTolerance)
    if (score === null) continue
    const length = getRouteLength(route.route)
    const viaCount = getViasFromRoutePoints(route.route).length
    const isBetter =
      score < bestScore - POINT_EPSILON ||
      (Math.abs(score - bestScore) <= POINT_EPSILON &&
        (length < bestLength - POINT_EPSILON ||
          (Math.abs(length - bestLength) <= POINT_EPSILON &&
            viaCount < bestViaCount)))
    if (!isBetter) continue
    bestRoute = route
    bestScore = score
    bestLength = length
    bestViaCount = viaCount
  }

  return bestRoute
}

const stitchReplacementRoutes = (
  section: FixedRouteSection,
  routes: readonly HighDensityRoute[],
  endpointTolerance: number,
): HighDensityRoute | null => {
  const vertices: RoutePoint[] = []
  const adjacency: Array<Array<{ to: number; cost: number }>> = []

  const getOrAddVertex = (point: RoutePoint): number => {
    for (let i = 0; i < vertices.length; i++) {
      const vertex = vertices[i]!
      if (
        vertex.z === point.z &&
        getPointDistance(vertex, point) <=
          REPLACEMENT_ENDPOINT_STRICT_TOLERANCE_MM
      ) {
        return i
      }
    }
    const index = vertices.length
    vertices.push({ x: point.x, y: point.y, z: point.z })
    adjacency.push([])
    return index
  }

  for (const route of routes) {
    let previousVertex: number | undefined
    for (const point of route.route) {
      const currentVertex = getOrAddVertex(point)
      if (previousVertex !== undefined && previousVertex !== currentVertex) {
        const a = vertices[previousVertex]!
        const b = vertices[currentVertex]!
        const cost = getPointDistance(a, b) + (a.z !== b.z ? 1e-3 : 0)
        adjacency[previousVertex]!.push({ to: currentVertex, cost })
        adjacency[currentVertex]!.push({ to: previousVertex, cost })
      }
      previousVertex = currentVertex
    }
  }

  const startCandidates: Array<{ index: number; dist: number }> = []
  const endCandidates: Array<{ index: number; dist: number }> = []
  for (let i = 0; i < vertices.length; i++) {
    const vertex = vertices[i]!
    if (vertex.z === section.start.point.z) {
      const dist = getPointDistance(vertex, section.start.point)
      if (dist <= endpointTolerance) startCandidates.push({ index: i, dist })
    }
    if (vertex.z === section.end.point.z) {
      const dist = getPointDistance(vertex, section.end.point)
      if (dist <= endpointTolerance) endCandidates.push({ index: i, dist })
    }
  }
  if (startCandidates.length === 0 || endCandidates.length === 0) return null

  const distances = new Array<number>(vertices.length).fill(
    Number.POSITIVE_INFINITY,
  )
  const previous = new Array<number>(vertices.length).fill(-1)
  const visited = new Array<boolean>(vertices.length).fill(false)

  for (const candidate of startCandidates) {
    if (candidate.dist < distances[candidate.index]!) {
      distances[candidate.index] = candidate.dist
    }
  }

  for (let step = 0; step < vertices.length; step++) {
    let current = -1
    let currentDistance = Number.POSITIVE_INFINITY
    for (let i = 0; i < vertices.length; i++) {
      if (!visited[i] && distances[i]! < currentDistance) {
        current = i
        currentDistance = distances[i]!
      }
    }
    if (current === -1) break
    visited[current] = true
    for (const edge of adjacency[current]!) {
      const nextDistance = currentDistance + edge.cost
      if (nextDistance < distances[edge.to]!) {
        distances[edge.to] = nextDistance
        previous[edge.to] = current
      }
    }
  }

  let bestEndVertex = -1
  let bestTotalCost = Number.POSITIVE_INFINITY
  for (const candidate of endCandidates) {
    const totalCost = distances[candidate.index]! + candidate.dist
    if (totalCost < bestTotalCost) {
      bestTotalCost = totalCost
      bestEndVertex = candidate.index
    }
  }
  if (bestEndVertex === -1 || !Number.isFinite(bestTotalCost)) return null

  const vertexPath: number[] = []
  for (let cursor = bestEndVertex; cursor !== -1; cursor = previous[cursor]!) {
    vertexPath.push(cursor)
  }
  vertexPath.reverse()

  const stitchedPoints: RoutePoint[] = []
  const appendUniquePoint = (point: RoutePoint): void => {
    const last = stitchedPoints.at(-1)
    if (last && pointsAreEqual(last, point)) return
    stitchedPoints.push({ x: point.x, y: point.y, z: point.z })
  }

  appendUniquePoint(section.start.point)
  for (const vertexIndex of vertexPath) {
    appendUniquePoint(vertices[vertexIndex]!)
  }
  appendUniquePoint(section.end.point)

  const templateRoute = routes[0]!
  return {
    ...templateRoute,
    connectionName: section.sourceRoutes[0]!.connectionName,
    rootConnectionName:
      section.sourceRoutes[0]!.rootConnectionName ??
      templateRoute.rootConnectionName,
    traceThickness: Math.max(...routes.map((route) => route.traceThickness)),
    viaDiameter: Math.max(...routes.map((route) => route.viaDiameter)),
    route: stitchedPoints,
    vias: getViasFromRoutePoints(stitchedPoints),
  }
}

/**
 * Resolves one or more regional fallback routes emitted for a single fixed
 * route section into one continuous replacement spanning `section.start.point`
 * to `section.end.point` (e.g. when same-net port repair appends a bridge
 * segment or duplicate route under the same connection name). Returns `null`
 * when no valid spanning replacement can be formed.
 */
export const resolveFixedRouteSectionReplacement = (
  section: FixedRouteSection,
  replacementRoutes: readonly HighDensityRoute[],
): HighDensityRoute | null => {
  const validRoutes = replacementRoutes.filter(
    (route) => route.route.length > 0,
  )
  if (validRoutes.length === 0) return null
  if (validRoutes.length === 1) return validRoutes[0]!

  const strictDirect = selectDirectReplacementRoute(
    section,
    validRoutes,
    REPLACEMENT_ENDPOINT_STRICT_TOLERANCE_MM,
  )
  if (strictDirect) return strictDirect

  const strictStitched = stitchReplacementRoutes(
    section,
    validRoutes,
    REPLACEMENT_ENDPOINT_STRICT_TOLERANCE_MM,
  )
  if (strictStitched) return strictStitched

  const endCapTolerance = Math.max(
    REPLACEMENT_ENDPOINT_STRICT_TOLERANCE_MM,
    Math.max(...validRoutes.map((route) => route.traceThickness)) / 2,
  )
  return (
    selectDirectReplacementRoute(section, validRoutes, endCapTolerance) ??
    stitchReplacementRoutes(section, validRoutes, endCapTolerance)
  )
}

const getNodeBounds = (node: NodeWithPortPoints): NodeBounds => ({
  minX: node.center.x - node.width / 2,
  maxX: node.center.x + node.width / 2,
  minY: node.center.y - node.height / 2,
  maxY: node.center.y + node.height / 2,
})

export const areAllPortPointsOnNodeBoundary = (
  node: NodeWithPortPoints,
): boolean => {
  const bounds = getNodeBounds(node)
  return node.portPoints.every(
    (portPoint) =>
      classifyPointInBounds({ point: portPoint, bounds }) === "on-boundary",
  )
}

const isPointInsideBounds = (point: RoutePoint, bounds: NodeBounds) =>
  point.x >= bounds.minX - POINT_EPSILON &&
  point.x <= bounds.maxX + POINT_EPSILON &&
  point.y >= bounds.minY - POINT_EPSILON &&
  point.y <= bounds.maxY + POINT_EPSILON

const interpolateRoutePoint = (
  start: RoutePoint,
  end: RoutePoint,
  t: number,
): RoutePoint => {
  if (t <= POINT_EPSILON) return start
  if (t >= 1 - POINT_EPSILON) return end
  return {
    x: start.x + (end.x - start.x) * t,
    y: start.y + (end.y - start.y) * t,
    z: start.z,
  }
}

const clipRouteSegmentToBounds = (
  start: RoutePoint,
  end: RoutePoint,
  bounds: NodeBounds,
): { start: RoutePoint; end: RoutePoint } | null => {
  const dx = end.x - start.x
  const dy = end.y - start.y

  if (Math.abs(dx) <= POINT_EPSILON && Math.abs(dy) <= POINT_EPSILON) {
    return isPointInsideBounds(start, bounds) &&
      isPointInsideBounds(end, bounds)
      ? { start, end }
      : null
  }

  let entryT = 0
  let exitT = 1
  const constraints: Array<[number, number]> = [
    [-dx, start.x - bounds.minX],
    [dx, bounds.maxX - start.x],
    [-dy, start.y - bounds.minY],
    [dy, bounds.maxY - start.y],
  ]

  for (const [direction, distanceToBoundary] of constraints) {
    if (Math.abs(direction) <= POINT_EPSILON) {
      if (distanceToBoundary < 0) return null
      continue
    }

    const boundaryT = distanceToBoundary / direction
    if (direction < 0) {
      entryT = Math.max(entryT, boundaryT)
    } else {
      exitT = Math.min(exitT, boundaryT)
    }
    if (entryT > exitT + POINT_EPSILON) return null
  }

  return {
    start: interpolateRoutePoint(start, end, entryT),
    end: interpolateRoutePoint(start, end, exitT),
  }
}

const getFixedRouteSlice = (
  route: PreloadedHighDensityRoute,
  node: NodeWithPortPoints,
): FixedRouteSlice | null => {
  const bounds = getNodeBounds(node)
  let start: RouteLocation | undefined
  let end: RouteLocation | undefined

  for (
    let segmentIndex = 0;
    segmentIndex < route.route.length - 1;
    segmentIndex++
  ) {
    const clippedSegment = clipRouteSegmentToBounds(
      route.route[segmentIndex]!,
      route.route[segmentIndex + 1]!,
      bounds,
    )
    if (!clippedSegment) continue

    start ??= {
      segmentIndex,
      point: clippedSegment.start,
    }
    end = {
      segmentIndex,
      point: clippedSegment.end,
    }
  }

  if (!start || !end) return null

  return {
    sourceRoute: route,
    start,
    end,
  }
}

const createFallbackPortPair = (
  section: FixedRouteSection,
): [PortPoint, PortPoint] => {
  const sourceRoute = section.sourceRoutes[0]!
  const portPointIdPrefix = `pipeline9_fallback:${sourceRoute.connectionName}`
  const startPortPointId = `${portPointIdPrefix}:start`
  const endPortPointId = `${portPointIdPrefix}:end`
  return [
    {
      ...section.start.point,
      portPointId: startPortPointId,
      nextPortPointId: endPortPointId,
      connectionName: sourceRoute.connectionName,
      rootConnectionName: sourceRoute.rootConnectionName,
    },
    {
      ...section.end.point,
      portPointId: endPortPointId,
      prevPortPointId: startPortPointId,
      connectionName: sourceRoute.connectionName,
      rootConnectionName: sourceRoute.rootConnectionName,
    },
  ]
}

const pointsAreEqual = (a: RoutePoint, b: RoutePoint) =>
  Math.abs(a.x - b.x) <= POINT_EPSILON &&
  Math.abs(a.y - b.y) <= POINT_EPSILON &&
  a.z === b.z

const fixedRouteSlicesAreContiguous = (
  previous: FixedRouteSlice,
  next: FixedRouteSlice,
): boolean =>
  previous.sourceRoute.preloadedTraceIndex ===
    next.sourceRoute.preloadedTraceIndex &&
  pointsAreEqual(previous.sourceRoute.route.at(-1)!, next.sourceRoute.route[0]!)

const fixedRouteSliceTouchesTargetLayer = (
  slice: FixedRouteSlice,
  targetLayers: ReadonlySet<number>,
): boolean => {
  if (targetLayers.size === 0) return true
  const routePointsInsideNode = [
    slice.start.point,
    ...slice.sourceRoute.route.slice(
      slice.start.segmentIndex + 1,
      slice.end.segmentIndex + 1,
    ),
    slice.end.point,
  ]
  return routePointsInsideNode.some((routePoint) =>
    targetLayers.has(routePoint.z),
  )
}

/**
 * Builds the regular high-density input used only after B01 fails. Fixed
 * each contiguous section of pre-routed copper crossing the node on a target
 * connection layer becomes one ordinary port pair, which lets the portfolio
 * reroute it together with the new traces in that region. Local fixed routes
 * on other layers remain immutable obstacles unless an immutable-first solve
 * proves that an exact route is the blocker and explicitly promotes it.
 * Repair-only callers with no target port points continue to make every
 * crossing section movable.
 */
export const createRegionalFallbackProblem = (
  node: NodeWithPortPoints,
  fixedRoutes: PreloadedHighDensityRoute[],
  promotedFixedRouteConnectionNames: ReadonlySet<string> = new Set(),
): RegionalFallbackProblem => {
  const fixedRouteSectionsByConnectionName = new Map<
    string,
    FixedRouteSection
  >()
  const fallbackPortPairs: Array<[PortPoint, PortPoint]> = []
  const targetLayers = new Set(node.portPoints.map((portPoint) => portPoint.z))

  const localSlices = fixedRoutes
    .map((fixedRoute) => getFixedRouteSlice(fixedRoute, node))
    .filter((slice): slice is FixedRouteSlice => slice !== null)
  const slices = localSlices
    .filter(
      (slice) =>
        slice.sourceRoute.isFixed !== true &&
        slice.sourceRoute.isThroughObstacle !== true &&
        (fixedRouteSliceTouchesTargetLayer(slice, targetLayers) ||
          promotedFixedRouteConnectionNames.has(
            slice.sourceRoute.connectionName,
          )),
    )
    .sort(
      (a, b) =>
        a.sourceRoute.preloadedTraceIndex - b.sourceRoute.preloadedTraceIndex ||
        a.sourceRoute.preloadedRouteIndex - b.sourceRoute.preloadedRouteIndex,
    )
  const movableFixedRoutes = new Set(slices.map((slice) => slice.sourceRoute))
  const fixedObstacleRoutes = localSlices
    .map((slice) => slice.sourceRoute)
    .filter((route) => !movableFixedRoutes.has(route))
  const sections: FixedRouteSection[] = []

  for (let sliceIndex = 0; sliceIndex < slices.length; sliceIndex++) {
    const slice = slices[sliceIndex]!
    const previousSlice = slices[sliceIndex - 1]
    const currentSection = sections.at(-1)
    if (
      previousSlice &&
      currentSection &&
      fixedRouteSlicesAreContiguous(previousSlice, slice)
    ) {
      currentSection.sourceRoutes.push(slice.sourceRoute)
      currentSection.end = slice.end
      continue
    }
    sections.push({
      sourceRoutes: [slice.sourceRoute],
      start: slice.start,
      end: slice.end,
    })
  }

  for (const section of sections) {
    // A zero-length slice still owns its position in a contiguous source
    // section, so a replacement spanning its neighbors must absorb it. An
    // isolated boundary contact cannot form a meaningful port pair. Retain
    // its copper as an obstacle rather than hiding it from the repair solver.
    if (
      section.start.point.z === section.end.point.z &&
      Math.hypot(
        section.start.point.x - section.end.point.x,
        section.start.point.y - section.end.point.y,
      ) <= BOUNDARY_COORDINATE_TOLERANCE_MM
    ) {
      fixedObstacleRoutes.push(...section.sourceRoutes)
      continue
    }
    const connectionName = section.sourceRoutes[0]!.connectionName
    if (fixedRouteSectionsByConnectionName.has(connectionName)) {
      throw new Error(
        `Pipeline9 regional fallback found duplicate fixed route section identity "${connectionName}"`,
      )
    }
    fixedRouteSectionsByConnectionName.set(connectionName, section)
    fallbackPortPairs.push(createFallbackPortPair(section))
  }

  return {
    nodeWithPortPoints: {
      ...node,
      portPoints: [
        ...node.portPoints,
        ...fallbackPortPairs.flatMap((pair) => pair),
      ],
      portPointsInPairs: [
        ...(node.portPointsInPairs ?? []),
        ...fallbackPortPairs,
      ],
    },
    fixedRouteSectionsByConnectionName,
    fixedObstacleRoutes,
  }
}

const orientReplacementPoints = (
  replacement: HighDensityRoute,
  section: FixedRouteSection,
): RoutePoint[] => {
  const points = replacement.route
  const first = points[0]
  const last = points.at(-1)
  if (!first || !last) {
    throw new Error(
      `Pipeline9 regional fallback produced an empty replacement for "${section.sourceRoutes[0]!.connectionName}"`,
    )
  }

  const forwardDistance =
    Math.hypot(
      first.x - section.start.point.x,
      first.y - section.start.point.y,
    ) + Math.hypot(last.x - section.end.point.x, last.y - section.end.point.y)
  const reverseDistance =
    Math.hypot(last.x - section.start.point.x, last.y - section.start.point.y) +
    Math.hypot(first.x - section.end.point.x, first.y - section.end.point.y)

  return reverseDistance < forwardDistance ? [...points].reverse() : points
}

const getViasFromRoutePoints = (
  points: RoutePoint[],
): Array<{ x: number; y: number }> => {
  const vias: Array<{ x: number; y: number }> = []
  for (let pointIndex = 0; pointIndex < points.length - 1; pointIndex++) {
    const start = points[pointIndex]!
    const end = points[pointIndex + 1]!
    if (
      start.z !== end.z &&
      Math.abs(start.x - end.x) <= POINT_EPSILON &&
      Math.abs(start.y - end.y) <= POINT_EPSILON
    ) {
      vias.push({ x: end.x, y: end.y })
    }
  }
  return vias
}

/** Splices a regular high-density replacement into a contiguous fixed route section. */
export const spliceFixedRouteSection = (
  section: FixedRouteSection,
  replacement: HighDensityRoute,
): PreloadedHighDensityRoute =>
  spliceFixedRouteSectionWithMutationMask({
    section,
    replacement,
    sourceMutationMasks: new Map(),
    replacementIsMutated: false,
  }).route

export type SplicedFixedRouteWithMutationMask = {
  route: PreloadedHighDensityRoute
  mutatedSegments: boolean[]
  replacementProducedSegment: boolean
}

/**
 * Splices a replacement while carrying exact segment-level mutation
 * provenance through the untouched prefix and suffix.
 */
export const spliceFixedRouteSectionWithMutationMask = ({
  section,
  replacement,
  sourceMutationMasks,
  replacementIsMutated,
}: {
  section: FixedRouteSection
  replacement: HighDensityRoute
  sourceMutationMasks: ReadonlyMap<string, readonly boolean[]>
  replacementIsMutated: boolean
}): SplicedFixedRouteWithMutationMask => {
  const immutableSourceRoute = section.sourceRoutes.find(
    (sourceRoute) => sourceRoute.isFixed === true,
  )
  if (immutableSourceRoute) {
    throw new Error(
      `Pipeline9 cannot splice fixed native trace "${immutableSourceRoute.connectionName}"`,
    )
  }
  const firstSourceRoute = section.sourceRoutes[0]!
  const lastSourceRoute = section.sourceRoutes.at(-1)!
  const replacementPoints = orientReplacementPoints(replacement, section)
  const route: RoutePoint[] = []
  const mutatedSegments: boolean[] = []

  const getSourceSegmentMutation = (
    sourceRoute: PreloadedHighDensityRoute,
    segmentIndex: number,
  ): boolean => {
    const mask = sourceMutationMasks.get(sourceRoute.connectionName)
    if (mask && mask.length !== sourceRoute.route.length - 1) {
      throw new Error(
        `Pipeline9 fixed route mutation mask for "${sourceRoute.connectionName}" has ${mask.length} segments, expected ${sourceRoute.route.length - 1}`,
      )
    }
    return mask?.[segmentIndex] ?? false
  }

  const appendPoint = (point: RoutePoint, mutated: boolean): void => {
    const previousPoint = route.at(-1)
    if (!previousPoint) {
      route.push(point)
      return
    }
    const sameXY = previousPoint.x === point.x && previousPoint.y === point.y
    if (sameXY && previousPoint.z === point.z) return
    if (previousPoint.z !== point.z && !sameXY) {
      const impliedTransitionPoint = { ...point, z: previousPoint.z }
      route.push(impliedTransitionPoint)
      mutatedSegments.push(mutated)
    }
    route.push(point)
    mutatedSegments.push(mutated)
  }

  appendPoint(firstSourceRoute.route[0]!, false)
  for (
    let pointIndex = 1;
    pointIndex <= section.start.segmentIndex;
    pointIndex++
  ) {
    appendPoint(
      firstSourceRoute.route[pointIndex]!,
      getSourceSegmentMutation(firstSourceRoute, pointIndex - 1),
    )
  }
  appendPoint(
    section.start.point,
    getSourceSegmentMutation(firstSourceRoute, section.start.segmentIndex),
  )
  const segmentCountBeforeReplacement = mutatedSegments.length
  for (const replacementPoint of replacementPoints.slice(1, -1)) {
    appendPoint(replacementPoint, replacementIsMutated)
  }
  appendPoint(section.end.point, replacementIsMutated)
  const replacementProducedSegment =
    mutatedSegments.length > segmentCountBeforeReplacement
  for (
    let pointIndex = section.end.segmentIndex + 1;
    pointIndex < lastSourceRoute.route.length;
    pointIndex++
  ) {
    appendPoint(
      lastSourceRoute.route[pointIndex]!,
      getSourceSegmentMutation(lastSourceRoute, pointIndex - 1),
    )
  }

  if (mutatedSegments.length !== route.length - 1) {
    throw new Error(
      `Pipeline9 produced an invalid mutation mask while splicing "${firstSourceRoute.connectionName}"`,
    )
  }

  return {
    route: {
      ...firstSourceRoute,
      preloadedRoutePositionStart: firstSourceRoute.preloadedRoutePositionStart,
      preloadedRoutePositionEnd: lastSourceRoute.preloadedRoutePositionEnd,
      traceThickness: Math.max(
        ...section.sourceRoutes.map(
          (sourceRoute) => sourceRoute.traceThickness,
        ),
      ),
      viaDiameter: Math.max(
        ...section.sourceRoutes.map((sourceRoute) => sourceRoute.viaDiameter),
      ),
      route,
      vias: getViasFromRoutePoints(route),
    },
    mutatedSegments,
    replacementProducedSegment,
  }
}
