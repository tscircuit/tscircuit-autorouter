import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { SimplifiedPcbTrace } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import type { PreloadedHighDensityRoute } from "./convertPreloadedTraceToHdRoutes"

type ApplyFixedRouteReplacementsParams = {
  originalTraces: SimplifiedPcbTrace[]
  originalFixedRoutes: PreloadedHighDensityRoute[]
  updatedFixedRoutes: PreloadedHighDensityRoute[]
  replacedConnectionNames: ReadonlySet<string>
  layerCount: number
  defaultViaHoleDiameter: number
  obstacles: Obstacle[]
  connMap: ConnectivityMap
}

type ApplyFixedRouteReplacementsResult = {
  updatedPreloadedTraces: SimplifiedPcbTrace[]
  mutatedPreloadedTraces: SimplifiedPcbTrace[]
}

type OrdinaryTraceSection = {
  routePositionStart: number
  routePositionEnd: number
}

type ConvertUpdatedTraceRoutesParams = {
  trace: SimplifiedPcbTrace
  updatedTraceRoutes: PreloadedHighDensityRoute[]
  layerCount: number
  defaultViaHoleDiameter: number
  obstacles: Obstacle[]
  connMap: ConnectivityMap
}

type RebuildThroughObstacleTraceParams = ConvertUpdatedTraceRoutesParams & {
  originalTraceRoutes: PreloadedHighDensityRoute[]
}

const POINT_EPSILON = 1e-9

const pointsAreEqual = (
  a: HighDensityRoute["route"][number],
  b: HighDensityRoute["route"][number],
) =>
  Math.abs(a.x - b.x) <= POINT_EPSILON &&
  Math.abs(a.y - b.y) <= POINT_EPSILON &&
  a.z === b.z

const pointsHaveSamePosition = (
  a: HighDensityRoute["route"][number],
  b: HighDensityRoute["route"][number],
) =>
  Math.abs(a.x - b.x) <= POINT_EPSILON && Math.abs(a.y - b.y) <= POINT_EPSILON

const appendConnectedRoute = (
  combinedPoints: HighDensityRoute["route"],
  route: HighDensityRoute,
): void => {
  if (combinedPoints.length === 0) {
    combinedPoints.push(...route.route)
    return
  }
  const previousEnd = combinedPoints.at(-1)!
  const first = route.route[0]!
  const last = route.route.at(-1)!
  const reverse =
    (!pointsAreEqual(previousEnd, first) &&
      pointsAreEqual(previousEnd, last)) ||
    (!pointsHaveSamePosition(previousEnd, first) &&
      pointsHaveSamePosition(previousEnd, last))
  const points = reverse ? [...route.route].reverse() : route.route
  const nextStart = points[0]!
  if (!pointsHaveSamePosition(previousEnd, nextStart)) {
    throw new Error(
      `Pipeline9 could not reconnect mutated preloaded segment "${route.connectionName}"`,
    )
  }
  if (pointsAreEqual(previousEnd, nextStart)) {
    // Via-only sections take their wire width from the adjoining section.
    previousEnd.traceThickness ??= nextStart.traceThickness
    const keepWidthTransition =
      nextStart.traceThickness !== undefined &&
      previousEnd.traceThickness !== nextStart.traceThickness
    combinedPoints.push(...points.slice(keepWidthTransition ? 0 : 1))
    return
  }
  combinedPoints.push(...points)
}

const comparePreloadedRouteOrder = (
  left: PreloadedHighDensityRoute,
  right: PreloadedHighDensityRoute,
) => {
  const leftStart = left.preloadedRoutePositionStart ?? left.preloadedRouteIndex
  const rightStart =
    right.preloadedRoutePositionStart ?? right.preloadedRouteIndex
  const leftEnd = left.preloadedRoutePositionEnd ?? leftStart
  const rightEnd = right.preloadedRoutePositionEnd ?? rightStart
  return (
    leftStart - rightStart ||
    leftEnd - rightEnd ||
    left.preloadedRouteIndex - right.preloadedRouteIndex ||
    left.connectionName.localeCompare(right.connectionName)
  )
}

const getMaximumOriginalTraceThickness = (
  trace: SimplifiedPcbTrace,
  startRoutePosition = 0,
  endRoutePosition = trace.route.length - 1,
): number | undefined => {
  const traceWidths = trace.route
    .slice(Math.floor(startRoutePosition), Math.ceil(endRoutePosition) + 1)
    .flatMap((routePoint) =>
      routePoint.route_type === "wire" ||
      routePoint.route_type === "through_obstacle"
        ? [routePoint.width]
        : [],
    )
  return traceWidths.length > 0 ? Math.max(...traceWidths) : undefined
}

const convertUpdatedTraceRoutes = ({
  trace,
  updatedTraceRoutes,
  layerCount,
  defaultViaHoleDiameter,
  obstacles,
  connMap,
}: ConvertUpdatedTraceRoutesParams): SimplifiedPcbTrace["route"] => {
  if (updatedTraceRoutes.length === 0) {
    throw new Error(
      `Pipeline9 lost every fixed route for mutated trace "${trace.pcb_trace_id}"`,
    )
  }
  const combinedPoints: HighDensityRoute["route"] = []
  let traceThickness = 0
  let viaDiameter = 0
  let rootConnectionName: string | undefined
  for (const updatedTraceRoute of [...updatedTraceRoutes].sort(
    comparePreloadedRouteOrder,
  )) {
    const hasWireSection = updatedTraceRoute.route.some(
      (point, index, points) => index > 0 && point.z === points[index - 1]!.z,
    )
    const routePositionStart =
      updatedTraceRoute.preloadedRoutePositionStart ??
      updatedTraceRoute.preloadedRouteIndex
    const routePositionEnd =
      updatedTraceRoute.preloadedRoutePositionEnd ??
      updatedTraceRoute.preloadedRouteIndex + 1
    const sectionWidth = getMaximumOriginalTraceThickness(
      trace,
      routePositionStart,
      routePositionEnd,
    )
    const viaSideWidths = new Map<number, number>()
    if (
      hasWireSection &&
      routePositionStart === routePositionEnd &&
      trace.route[routePositionStart]?.route_type === "via"
    ) {
      // A moved via adds wire to a section that originally held only the drill.
      for (const position of [routePositionStart - 1, routePositionStart + 1]) {
        const point = trace.route[position]
        if (point?.route_type !== "wire") continue
        viaSideWidths.set(mapLayerNameToZ(point.layer, layerCount), point.width)
      }
    }
    const wireWidth = sectionWidth ?? Math.max(...viaSideWidths.values())
    if (hasWireSection && !(wireWidth > 0)) {
      throw new Error(
        `Pipeline9 cannot resolve the original width of preloaded section "${updatedTraceRoute.connectionName}"`,
      )
    }
    appendConnectedRoute(combinedPoints, {
      ...updatedTraceRoute,
      route: updatedTraceRoute.route.map((point) => ({
        ...point,
        ...(hasWireSection
          ? {
              traceThickness:
                point.traceThickness ?? viaSideWidths.get(point.z) ?? wireWidth,
            }
          : {}),
      })),
    })
    traceThickness = Math.max(traceThickness, updatedTraceRoute.traceThickness)
    viaDiameter = Math.max(viaDiameter, updatedTraceRoute.viaDiameter)
    rootConnectionName ??= updatedTraceRoute.rootConnectionName
  }
  const combinedRoute: HighDensityRoute = {
    connectionName: trace.connection_name,
    rootConnectionName,
    traceThickness: getMaximumOriginalTraceThickness(trace) ?? traceThickness,
    viaDiameter,
    route: combinedPoints,
    vias: combinedPoints.slice(0, -1).flatMap((point, pointIndex) => {
      const nextPoint = combinedPoints[pointIndex + 1]!
      return point.z !== nextPoint.z &&
        Math.abs(point.x - nextPoint.x) <= POINT_EPSILON &&
        Math.abs(point.y - nextPoint.y) <= POINT_EPSILON
        ? [{ x: nextPoint.x, y: nextPoint.y }]
        : []
    }),
  }
  return convertHdRouteToSimplifiedRoute(combinedRoute, layerCount, {
    defaultViaHoleDiameter,
    obstacles,
    connMap,
  })
}

const getOrdinaryTraceSections = (
  trace: SimplifiedPcbTrace,
): OrdinaryTraceSection[] => {
  const sections: OrdinaryTraceSection[] = []
  let routePositionStart = 0
  for (
    let routePosition = 0;
    routePosition < trace.route.length;
    routePosition++
  ) {
    if (trace.route[routePosition]?.route_type !== "through_obstacle") continue
    if (routePositionStart < routePosition) {
      sections.push({
        routePositionStart,
        routePositionEnd: routePosition - 1,
      })
    }
    routePositionStart = routePosition + 1
  }
  if (routePositionStart < trace.route.length) {
    sections.push({
      routePositionStart,
      routePositionEnd: trace.route.length - 1,
    })
  }
  return sections
}

const getRoutesWithinOrdinarySection = (
  routes: PreloadedHighDensityRoute[],
  section: OrdinaryTraceSection,
): PreloadedHighDensityRoute[] => {
  return routes.filter((route) => {
    if (route.isThroughObstacle === true) return false
    const routePositionStart = route.preloadedRoutePositionStart
    const routePositionEnd = route.preloadedRoutePositionEnd
    if (routePositionStart === undefined || routePositionEnd === undefined) {
      throw new Error(
        `Pipeline9 fixed route "${route.connectionName}" is missing route-position metadata`,
      )
    }
    const rangeStart = Math.min(routePositionStart, routePositionEnd)
    const rangeEnd = Math.max(routePositionStart, routePositionEnd)
    return (
      rangeStart >= section.routePositionStart - POINT_EPSILON &&
      rangeEnd <= section.routePositionEnd + POINT_EPSILON
    )
  })
}

const rebuildThroughObstacleTrace = ({
  trace,
  originalTraceRoutes,
  updatedTraceRoutes,
  layerCount,
  defaultViaHoleDiameter,
  obstacles,
  connMap,
}: RebuildThroughObstacleTraceParams): SimplifiedPcbTrace["route"] => {
  if (updatedTraceRoutes.length === 0) {
    throw new Error(
      `Pipeline9 lost every fixed route for mutated trace "${trace.pcb_trace_id}"`,
    )
  }
  const sections = getOrdinaryTraceSections(trace)
  const ordinaryUpdatedRoutes = updatedTraceRoutes.filter(
    (route) => route.isThroughObstacle !== true,
  )
  for (const route of ordinaryUpdatedRoutes) {
    const containingSectionCount = sections.filter((section) =>
      getRoutesWithinOrdinarySection([route], section).includes(route),
    ).length
    if (containingSectionCount !== 1) {
      throw new Error(
        `Pipeline9 fixed route "${route.connectionName}" crosses an immutable through-obstacle primitive`,
      )
    }
  }
  const rebuiltRoute: SimplifiedPcbTrace["route"] = []
  let nextOriginalRoutePosition = 0
  for (const section of sections) {
    rebuiltRoute.push(
      ...trace.route.slice(
        nextOriginalRoutePosition,
        section.routePositionStart,
      ),
    )
    const originalSectionRoutes = getRoutesWithinOrdinarySection(
      originalTraceRoutes,
      section,
    )
    const sectionRoutes = getRoutesWithinOrdinarySection(
      updatedTraceRoutes,
      section,
    )
    if (originalSectionRoutes.length > 0 && sectionRoutes.length === 0) {
      throw new Error(
        `Pipeline9 lost every fixed route for an ordinary section of mutated trace "${trace.pcb_trace_id}"`,
      )
    }
    rebuiltRoute.push(
      ...(sectionRoutes.length > 0
        ? convertUpdatedTraceRoutes({
            trace,
            updatedTraceRoutes: sectionRoutes,
            layerCount,
            defaultViaHoleDiameter,
            obstacles,
            connMap,
          })
        : trace.route.slice(
            section.routePositionStart,
            section.routePositionEnd + 1,
          )),
    )
    nextOriginalRoutePosition = section.routePositionEnd + 1
  }
  rebuiltRoute.push(...trace.route.slice(nextOriginalRoutePosition))
  return rebuiltRoute
}

/**
 * Rebuilds only the preloaded traces touched by a regional fallback. Untouched
 * traces retain their original serialized representation and PCB trace ids.
 * Points are in board-world mm (+X right, +Y up); z indexes copper layers.
 */
export const applyFixedRouteReplacementsToPreloadedTraces = ({
  originalTraces,
  originalFixedRoutes,
  updatedFixedRoutes,
  replacedConnectionNames,
  layerCount,
  defaultViaHoleDiameter,
  obstacles,
  connMap,
}: ApplyFixedRouteReplacementsParams): ApplyFixedRouteReplacementsResult => {
  const originalFixedRoutesByTraceIndex = new Map<
    number,
    PreloadedHighDensityRoute[]
  >()
  const updatedFixedRoutesByTraceIndex = new Map<
    number,
    PreloadedHighDensityRoute[]
  >()

  for (const originalFixedRoute of originalFixedRoutes) {
    const traceRoutes =
      originalFixedRoutesByTraceIndex.get(
        originalFixedRoute.preloadedTraceIndex,
      ) ?? []
    traceRoutes.push(originalFixedRoute)
    originalFixedRoutesByTraceIndex.set(
      originalFixedRoute.preloadedTraceIndex,
      traceRoutes,
    )
  }
  for (const updatedFixedRoute of updatedFixedRoutes) {
    const traceRoutes =
      updatedFixedRoutesByTraceIndex.get(
        updatedFixedRoute.preloadedTraceIndex,
      ) ?? []
    traceRoutes.push(updatedFixedRoute)
    updatedFixedRoutesByTraceIndex.set(
      updatedFixedRoute.preloadedTraceIndex,
      traceRoutes,
    )
  }

  const mutatedPreloadedTraces: SimplifiedPcbTrace[] = []
  const updatedPreloadedTraces = originalTraces.map((trace, traceIndex) => {
    const originalTraceRoutes = (
      originalFixedRoutesByTraceIndex.get(traceIndex) ?? []
    ).sort(comparePreloadedRouteOrder)
    const traceWasMutated = originalTraceRoutes.some((route) =>
      replacedConnectionNames.has(route.connectionName),
    )
    if (!traceWasMutated) return trace
    if (trace.isFixed) {
      throw new Error(
        `Pipeline9 cannot replace fixed preloaded trace "${trace.pcb_trace_id}"`,
      )
    }
    const updatedTraceRoutes = (
      updatedFixedRoutesByTraceIndex.get(traceIndex) ?? []
    ).sort(comparePreloadedRouteOrder)
    const hasThroughObstacle = trace.route.some(
      (routePoint) => routePoint.route_type === "through_obstacle",
    )
    const mutatedTrace: SimplifiedPcbTrace = {
      ...trace,
      __replaces_pcb_trace_id: trace.pcb_trace_id,
      route: hasThroughObstacle
        ? rebuildThroughObstacleTrace({
            trace,
            originalTraceRoutes,
            updatedTraceRoutes,
            layerCount,
            defaultViaHoleDiameter,
            obstacles,
            connMap,
          })
        : convertUpdatedTraceRoutes({
            trace,
            updatedTraceRoutes,
            layerCount,
            defaultViaHoleDiameter,
            obstacles,
            connMap,
          }),
    }
    mutatedPreloadedTraces.push(mutatedTrace)
    return mutatedTrace
  })

  return {
    updatedPreloadedTraces,
    mutatedPreloadedTraces,
  }
}
