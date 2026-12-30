import {
  isPointInsideBounds,
  pointToSegmentDistance,
} from "@tscircuit/math-utils"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type {
  Obstacle,
  SimpleRouteConnection,
  SimplifiedPcbTrace,
  SimplifiedPcbTraces,
} from "lib/types"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import { convertSimplifiedPcbTraceToHighDensityRoute } from "lib/utils/convertSimplifiedPcbTraceToHighDensityRoute"
import { convertPreloadedTraceToHdRoutes } from "./convertPreloadedTraceToHdRoutes"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import {
  arePipeline9RoutesOnSameNet,
  getPipeline9RouteCopperGeometry,
  type Pipeline9Bounds,
} from "./pipeline9FixedRouteCopper"
import { getPipeline9JunctionViaPoints } from "./getPipeline9JunctionViaPoints"
import { getPipeline9GrownBounds } from "./getPipeline9RouteBounds"
import {
  createPipeline9ExactPathKeepouts,
  isPipeline9ExactPathClear,
  routePipeline9ExactPath,
  type Pipeline9ExactPathPoint,
  type Pipeline9ExactPathProblem,
} from "./routePipeline9ExactPath"

type Point = { x: number; y: number }
type ErrorCenter = Point & { minTraceClearance?: number }
type RoutePoint = HighDensityRoute["route"][number]

type TraceClearanceRules = {
  connections: SimpleRouteConnection[]
  violations: Record<string, unknown>[]
  preloadedTraces: SimplifiedPcbTraces
  minTraceWidth: number
  defaultViaDiameter: number
  defaultViaHoleDiameter: number
}

/** Everything an enabled stage needs to reroute exactly. */
type Pipeline9ExactRerouteProblem = {
  /** The routes the solver may change. */
  hdRoutes: HighDensityRoute[]
  obstacles: Obstacle[]
  connMap: ConnectivityMap
  layerCount: number
  allowBlindAndBuriedVias: boolean
  /** Board area, board-world mm (+X right, +Y up). */
  bounds: Pipeline9Bounds
  boardEdgeClearance: number
  traceClearance: number
  repairImmovableCopper?: boolean
  viaToPadClearance: number
  /** Smallest centre distance (mm) of two separate vias of one net. */
  sameNetViaSpacing: number
  /** One entry per design-rule error; undefined where it has no location. */
  getDrcErrorCenters: (
    hdRoutes: HighDensityRoute[],
    replacements: SimplifiedPcbTraces,
  ) => (ErrorCenter | undefined)[]
} & (
  | { fixedHdRoutes: HighDensityRoute[] }
  | { traceRules: TraceClearanceRules }
)

export type Pipeline9ExactRerouteSolverParams =
  /** A disabled stage returns its routes unchanged. */
  | { isEnabled: false; hdRoutes: HighDensityRoute[] }
  | ({ isEnabled: true } & Pipeline9ExactRerouteProblem)

/**
 * One route to cut inside a square window around an error and route anew,
 * alone or together with a route of another net that is in its way.
 */
type RerouteAttempt = {
  errorCenter: Point
  routeIndex: number
  blockerIndex?: number
  windowSize: number
}

/** The part of a route inside a window, between two points that stay. */
type RouteSection = {
  /** Last route point kept before the section. */
  firstIndex: number
  /** First route point kept after the section. */
  lastIndex: number
  start: Pipeline9ExactPathPoint
  end: Pipeline9ExactPathPoint
  traceWidth: number
  hasPointWidths: boolean
}

/** The routes around one attempt and the sections it routes anew. */
type PathSearchWindow = {
  routes: HighDensityRoute[]
  /** The route the path is for. */
  routeIndex: number
  /** Routes count without these sections: they are being routed anew. */
  cutSections: ReadonlyMap<number, RouteSection>
  window: Pipeline9Bounds
}

/** Window side lengths in mm, tried from the smallest. */
const WINDOW_SIZES_MM = [1.5, 3, 5, 8] as const
/** Routes with copper this close to an error's location take part in it. */
const ERROR_REACH_MM = 0.3
/** Routes of other nets this close to an error may be in the way. */
const BLOCKER_REACH_MM = 0.6
const MAX_BLOCKERS_PER_ROUTE = 3
/** Obstacles this far outside a window can still constrain a path in it. */
const OBSTACLE_REACH_MM = 1
const POINT_EPSILON_MM = 1e-6

/** The parameter range of segment `start`-`end` that lies inside `bounds`. */
function clipSegmentToBounds(
  { start, end }: { start: Point; end: Point },
  bounds: Pipeline9Bounds,
): { enter: number; exit: number } | undefined {
  let enter = 0
  let exit = 1
  const limits: [number, number, number][] = [
    [end.x - start.x, bounds.minX - start.x, bounds.maxX - start.x],
    [end.y - start.y, bounds.minY - start.y, bounds.maxY - start.y],
  ]
  for (const [delta, toMin, toMax] of limits) {
    if (Math.abs(delta) < POINT_EPSILON_MM) {
      if (toMin > 0 || toMax < 0) return undefined
      continue
    }
    enter = Math.max(enter, Math.min(toMin / delta, toMax / delta))
    exit = Math.min(exit, Math.max(toMin / delta, toMax / delta))
  }
  if (enter > exit) return undefined
  return { enter, exit }
}

/**
 * The point at fraction `t` of the way from `from` to `to`. It is on the
 * layer of `to` unless `t` is 0.
 */
function interpolateRoutePoint({
  from,
  to,
  t,
}: {
  from: RoutePoint
  to: RoutePoint
  t: number
}): Pipeline9ExactPathPoint {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
    z: t === 0 ? from.z : to.z,
  }
}

/**
 * Removes the design-rule errors that the repair stages before it left.
 *
 * For each error it takes a route that passes the error's location, cuts out
 * the part inside a window around it and routes that part again with
 * `routePipeline9ExactPath`, which keeps every clearance to all other copper
 * and pads in the window. The new part is kept only when the board then has
 * fewer errors. Each route near the error is tried, in windows of growing
 * size, first alone and then together with each nearby route of another net.
 *
 * It is a best-effort improver: it ends solved once every remaining error
 * has been tried, keeping the best routes it found, which can still have
 * errors. Its `stats` report how many errors it started and ended with and
 * how many attempts it accepted.
 */
export class Pipeline9ExactRerouteSolver extends BaseSolver {
  routes: HighDensityRoute[]
  errorCenters: (ErrorCenter | undefined)[]
  updatedPreloadedTraces?: SimplifiedPcbTraces
  mutatedPreloadedTraces?: SimplifiedPcbTraces
  private fixedHdRoutes: HighDensityRoute[] = []
  private readonly movablePreloads: {
    trace: SimplifiedPcbTrace
    route: HighDensityRoute
  }[] = []
  private readonly clearanceByConnection = new Map<string, number>()
  private attempts: RerouteAttempt[] = []
  private readonly triedErrorKeys = new Set<string>()

  constructor(readonly params: Pipeline9ExactRerouteSolverParams) {
    super()
    this.routes = params.hdRoutes
    this.errorCenters = []
    if (params.isEnabled) {
      if ("traceRules" in params) this.preparePreloadedRoutes(params.traceRules)
      else this.fixedHdRoutes = params.fixedHdRoutes
      this.errorCenters = params.getDrcErrorCenters(params.hdRoutes, [])
    }
    this.MAX_ITERATIONS = 1e6
    this.stats = {
      initialErrorCount: this.errorCenters.length,
      attemptCount: 0,
      routedAttemptCount: 0,
      acceptedAttemptCount: 0,
    }
  }

  override getSolverName(): string {
    return "Pipeline9ExactRerouteSolver"
  }

  /** The reroute problem. Only an enabled stage has errors to work on. */
  private get problem(): Pipeline9ExactRerouteProblem {
    if (!this.params.isEnabled) {
      throw new Error("Pipeline9ExactRerouteSolver is disabled")
    }
    return this.params
  }

  /** Only the wires involved in a clearance violation may leave the fixed set. */
  private preparePreloadedRoutes(rules: TraceClearanceRules): void {
    const { preloadedTraces, defaultViaDiameter } = rules
    const affectedTraceIds = new Set<string>()
    for (const { pcb_trace_ids } of rules.violations) {
      if (!Array.isArray(pcb_trace_ids) || pcb_trace_ids.length !== 2) {
        throw new Error("Trace clearance violation is missing the affected pair")
      }
      for (const id of pcb_trace_ids) affectedTraceIds.add(id)
    }
    const { layerCount, connMap } = this.problem
    for (const { name, minTraceClearance } of rules.connections) {
      if (minTraceClearance) {
        this.clearanceByConnection.set(name, minTraceClearance)
      }
    }
    for (const [index, trace] of preloadedTraces.entries()) {
      if (
        affectedTraceIds.has(trace.pcb_trace_id) &&
        !trace.isFixed &&
        trace.connectsTo?.length === 2 &&
        trace.route.every((point) => point.route_type === "wire")
      ) {
        // Keep the whole wire so that its two terminals anchor the detour.
        const route = convertSimplifiedPcbTraceToHighDensityRoute(trace, {
          layerCount,
          defaultViaDiameter,
          defaultTraceThickness: rules.minTraceWidth,
          rootConnectionName: trace.connection_name,
        })
        this.movablePreloads.push({ trace, route })
        if (trace.minTraceClearance) {
          this.clearanceByConnection.set(
            route.connectionName,
            trace.minTraceClearance,
          )
        }
        continue
      }
      const fixed = convertPreloadedTraceToHdRoutes(
        trace,
        index,
        layerCount,
        defaultViaDiameter,
        connMap,
      )
      this.fixedHdRoutes.push(...fixed)
      if (trace.minTraceClearance) {
        for (const route of fixed) {
          this.clearanceByConnection.set(
            route.connectionName,
            trace.minTraceClearance,
          )
        }
      }
    }
    if (this.movablePreloads.length) {
      this.routes = [
        ...this.routes,
        ...this.movablePreloads.map(({ route }) => route),
      ]
    }
  }

  getOutput(): HighDensityRoute[] {
    return this.movablePreloads.length
      ? this.routes.slice(0, this.params.hdRoutes.length)
      : this.routes
  }

  private getReplacements(routes: HighDensityRoute[]): SimplifiedPcbTraces {
    const params = this.problem
    if (!("traceRules" in params)) return []
    const { defaultViaHoleDiameter } = params.traceRules
    return this.movablePreloads.flatMap(({ trace, route }, index) => {
      const candidate = routes[params.hdRoutes.length + index]!
      if (candidate === route) return []
      return [
        {
          ...trace,
          __replaces_pcb_trace_id: trace.pcb_trace_id,
          route: convertHdRouteToSimplifiedRoute(candidate, params.layerCount, {
            defaultViaHoleDiameter,
            obstacles: params.obstacles,
            connMap: params.connMap,
          }),
        },
      ]
    })
  }

  override _step(): void {
    const attempt = this.attempts.shift()
    if (!attempt) {
      if (this.queueAttemptsForNextError()) return
      // Every remaining error has been tried: keep the best routes found.
      this.stats.remainingErrorCount = this.errorCenters.length
      if ("traceRules" in this.params && this.movablePreloads.length) {
        const replacements = new Map(
          this.getReplacements(this.routes).map((trace) => [
            trace.pcb_trace_id,
            trace,
          ]),
        )
        this.updatedPreloadedTraces = this.params.traceRules.preloadedTraces.map(
          (trace) => replacements.get(trace.pcb_trace_id) ?? trace,
        )
        this.mutatedPreloadedTraces = this.updatedPreloadedTraces.filter(
          (trace) => trace.__replaces_pcb_trace_id !== undefined,
        )
      }
      this.solved = true
      return
    }
    this.stats.attemptCount++
    const candidateRoutes = this.getRoutesWithReroute(attempt)
    if (!candidateRoutes) return
    this.stats.routedAttemptCount++
    const candidateErrorCenters = this.problem.getDrcErrorCenters(
      this.movablePreloads.length
        ? candidateRoutes.slice(0, this.params.hdRoutes.length)
        : candidateRoutes,
      this.getReplacements(candidateRoutes),
    )
    if (candidateErrorCenters.length >= this.errorCenters.length) return
    this.stats.acceptedAttemptCount++
    this.routes = candidateRoutes
    this.errorCenters = candidateErrorCenters
    // The board changed: errors that could not be solved before may be now.
    this.attempts = []
    this.triedErrorKeys.clear()
  }

  private queueAttemptsForNextError(): boolean {
    if (!this.params.isEnabled) return false
    // Ordinary errors keep their original eligibility. A local rule only
    // opens an extra search window at the violation that carries it.
    const repairImmovable = this.params.repairImmovableCopper !== false
    const junctionViaPoints = repairImmovable
      ? getPipeline9JunctionViaPoints(this.routes)
      : []
    const errorCenter = this.errorCenters.find(
      (center): center is ErrorCenter =>
        center !== undefined &&
        !this.triedErrorKeys.has(
          `${center.x.toFixed(3)},${center.y.toFixed(3)}`,
        ) &&
        (center.minTraceClearance !== undefined ||
          (repairImmovable &&
            this.isNearImmovableCopper(center, junctionViaPoints))),
    )
    if (!errorCenter) return false
    const extraReach = errorCenter.minTraceClearance ?? 0
    this.triedErrorKeys.add(
      `${errorCenter.x.toFixed(3)},${errorCenter.y.toFixed(3)}`,
    )
    const nearbyRoutes = this.routes
      .map((route, routeIndex) => ({
        routeIndex,
        distance: this.getDistanceToRoute(errorCenter, route),
      }))
      .filter(({ distance }) => distance <= BLOCKER_REACH_MM + extraReach)
      .sort((left, right) => left.distance - right.distance)
    const routeReach = ERROR_REACH_MM + extraReach
    const routeIndexes = nearbyRoutes
      .filter(({ distance }) => distance <= routeReach)
      .map(({ routeIndex }) => routeIndex)
    // The window is centered on the gap. To give each eligible wire the
    // full search radius, extend both sides by its maximum offset.
    const windowSizes = extraReach > 0
      ? [...WINDOW_SIZES_MM, Math.max(...WINDOW_SIZES_MM) + 2 * routeReach]
      : WINDOW_SIZES_MM
    for (const windowSize of windowSizes) {
      for (const routeIndex of routeIndexes) {
        this.attempts.push({ errorCenter, routeIndex, windowSize })
      }
    }
    // Moving one route alone can be impossible while another net holds the
    // only free place: then move both.
    for (const windowSize of windowSizes) {
      for (const routeIndex of routeIndexes) {
        const blockerIndexes = nearbyRoutes
          .map((nearbyRoute) => nearbyRoute.routeIndex)
          .filter(
            (blockerIndex) =>
              !arePipeline9RoutesOnSameNet(
                {
                  left: this.routes[routeIndex]!,
                  right: this.routes[blockerIndex]!,
                },
                this.problem.connMap,
              ),
          )
          .slice(0, MAX_BLOCKERS_PER_ROUTE)
        for (const blockerIndex of blockerIndexes) {
          this.attempts.push({
            errorCenter,
            routeIndex,
            blockerIndex,
            windowSize,
          })
        }
      }
    }
    return true
  }

  /**
   * True when copper the other repair stages cannot move reaches near
   * `point`: copper that stays as it is, or a via where several routes
   * change layer together.
   */
  private isNearImmovableCopper(
    point: Point,
    junctionViaPoints: Point[],
  ): boolean {
    const isNearJunctionVia = junctionViaPoints.some(
      (via) => Math.hypot(via.x - point.x, via.y - point.y) <= BLOCKER_REACH_MM,
    )
    if (isNearJunctionVia) return true
    return this.fixedHdRoutes.some(
      (route) => this.getDistanceToRoute(point, route) <= BLOCKER_REACH_MM,
    )
  }

  /** Distance in mm from a point to the copper of a route on any layer. */
  private getDistanceToRoute(point: Point, route: HighDensityRoute): number {
    let distance = Number.POSITIVE_INFINITY
    for (let pointIndex = 1; pointIndex < route.route.length; pointIndex++) {
      const start = route.route[pointIndex - 1]!
      const end = route.route[pointIndex]!
      const copperRadius =
        start.z === end.z
          ? (start.traceThickness ?? route.traceThickness) / 2
          : route.viaDiameter / 2
      distance = Math.min(
        distance,
        pointToSegmentDistance(point, start, end) - copperRadius,
      )
    }
    return distance
  }

  /**
   * The stretch of `route` around the segment nearest `center`, from where it
   * enters `window` to where it leaves it, or undefined when a point that
   * would be replaced carries data a new path cannot keep.
   */
  private getRouteSection({
    route,
    center,
    window,
  }: {
    route: HighDensityRoute
    center: Point
    window: Pipeline9Bounds
  }): RouteSection | undefined {
    const points = route.route
    if (points.length < 2 || (route.jumpers?.length ?? 0) > 0) return undefined
    let nearestIndex = 0
    let nearestDistance = Number.POSITIVE_INFINITY
    for (let pointIndex = 0; pointIndex < points.length - 1; pointIndex++) {
      const distance = pointToSegmentDistance(
        center,
        points[pointIndex]!,
        points[pointIndex + 1]!,
      )
      if (distance >= nearestDistance) continue
      nearestDistance = distance
      nearestIndex = pointIndex
    }
    let firstIndex = nearestIndex
    while (firstIndex > 0 && isPointInsideBounds(points[firstIndex]!, window)) {
      firstIndex--
    }
    let lastIndex = nearestIndex + 1
    while (
      lastIndex < points.length - 1 &&
      isPointInsideBounds(points[lastIndex]!, window)
    ) {
      lastIndex++
    }
    const entry = clipSegmentToBounds(
      { start: points[firstIndex]!, end: points[firstIndex + 1]! },
      window,
    )
    const exit = clipSegmentToBounds(
      { start: points[lastIndex - 1]!, end: points[lastIndex]! },
      window,
    )
    if (!entry || !exit) return undefined
    for (let pointIndex = firstIndex; pointIndex < lastIndex; pointIndex++) {
      const point = points[pointIndex]!
      const isReplaced = pointIndex > firstIndex
      if (
        point.toNextSegmentType !== undefined ||
        point.toNextSegmentCircuitJsonMetadata !== undefined ||
        point.insideJumperPad ||
        (isReplaced && point.pcb_port_id !== undefined)
      ) {
        return undefined
      }
    }
    const sectionPoints = points.slice(firstIndex, lastIndex + 1)
    return {
      firstIndex,
      lastIndex,
      start: interpolateRoutePoint({
        from: points[firstIndex]!,
        to: points[firstIndex + 1]!,
        t: entry.enter,
      }),
      end: interpolateRoutePoint({
        from: points[lastIndex]!,
        to: points[lastIndex - 1]!,
        t: 1 - exit.exit,
      }),
      traceWidth: Math.max(
        ...sectionPoints.map(
          (point) => point.traceThickness ?? route.traceThickness,
        ),
      ),
      hasPointWidths: sectionPoints.some(
        (point) => point.traceThickness !== undefined,
      ),
    }
  }

  /**
   * Everything in and around `window` that a new path for the route at
   * `routeIndex` must clear. Routes in `cutSections` count without their
   * section: those parts are being routed anew.
   */
  private getPathObstacles({
    routes,
    routeIndex,
    cutSections,
    window,
  }: PathSearchWindow): Pick<
    Pipeline9ExactPathProblem,
    "wires" | "vias" | "pads"
  > {
    const route = routes[routeIndex]!
    const { connMap, layerCount, allowBlindAndBuriedVias } = this.problem
    const { traceClearance } = this.problem
    const { clearanceByConnection } = this
    const ownClearance = clearanceByConnection.get(route.connectionName) ?? 0
    const nearWindow = getPipeline9GrownBounds({
      bounds: window,
      margin: OBSTACLE_REACH_MM,
    })
    const wires: Pipeline9ExactPathProblem["wires"] = []
    const vias: Pipeline9ExactPathProblem["vias"] = []
    const otherRoutes = [
      ...routes.flatMap((otherRoute, otherIndex) => {
        const cutSection = cutSections.get(otherIndex)
        if (!cutSection) return [otherRoute]
        const { firstIndex, lastIndex } = cutSection
        return [
          { ...otherRoute, route: otherRoute.route.slice(0, firstIndex + 1) },
          { ...otherRoute, route: otherRoute.route.slice(lastIndex) },
        ]
      }),
      ...this.fixedHdRoutes,
    ]
    for (const otherRoute of otherRoutes) {
      const isSameNet = arePipeline9RoutesOnSameNet(
        { left: route, right: otherRoute },
        connMap,
      )
      const copper = getPipeline9RouteCopperGeometry(otherRoute, {
        layerCount,
        allowBlindAndBuriedVias,
      })
      for (const via of copper.viaSpans) {
        if (isPointInsideBounds(via.center, nearWindow)) {
          vias.push({ ...via, isSameNet })
        }
      }
      if (isSameNet) continue
      // The additional spacing belongs to this wire pair only. Vias and
      // pads still use the board's own clearances.
      const pairClearance = Math.max(
        traceClearance,
        ownClearance,
        clearanceByConnection.get(otherRoute.connectionName) ?? 0,
      )
      const extraClearance = pairClearance - traceClearance
      const wireWindow = extraClearance
        ? getPipeline9GrownBounds({ bounds: nearWindow, margin: extraClearance })
        : nearWindow
      for (const wire of copper.wireSegments) {
        if (!clipSegmentToBounds(wire, wireWindow)) continue
        wires.push(extraClearance ? { ...wire, extraClearance } : wire)
      }
    }
    const routeName = route.rootConnectionName ?? route.connectionName
    const netId = connMap.getNetConnectedToId(routeName) ?? routeName
    const pads = this.problem.obstacles
      .filter((obstacle) =>
        isPointInsideBounds(
          obstacle.center,
          getPipeline9GrownBounds({
            bounds: window,
            margin:
              OBSTACLE_REACH_MM +
              Math.hypot(obstacle.width, obstacle.height) / 2,
          }),
        ),
      )
      .map((obstacle) => ({
        obstacle,
        zLayers:
          obstacle.zLayers ??
          obstacle.layers.map((layer) => mapLayerNameToZ(layer, layerCount)),
        isSameNet: obstacle.connectedTo.some(
          (id) => (connMap.getNetConnectedToId(id) ?? id) === netId,
        ),
      }))
    return { wires, vias, pads }
  }

  /**
   * The route at `routeIndex` with its section in `cutSections` replaced by
   * an exact path through `window`, or undefined without one. A section that
   * already keeps every clearance gives `routeWhenClear`.
   */
  private getReroutedRoute({
    routes,
    routeIndex,
    cutSections,
    window,
    routeWhenClear,
  }: PathSearchWindow & {
    routeWhenClear: HighDensityRoute | undefined
  }): HighDensityRoute | undefined {
    const route = routes[routeIndex]!
    const section = cutSections.get(routeIndex)!
    const problem: Pipeline9ExactPathProblem = {
      start: section.start,
      end: section.end,
      bounds: window,
      layerCount: this.problem.layerCount,
      zLayers: Array.from({ length: this.problem.layerCount }, (_, z) => z),
      traceWidth: section.traceWidth,
      viaDiameter: route.viaDiameter,
      traceClearance: this.problem.traceClearance,
      viaToPadClearance: this.problem.viaToPadClearance,
      sameNetViaSpacing: this.problem.sameNetViaSpacing,
      ...this.getPathObstacles({ routes, routeIndex, cutSections, window }),
    }
    const keepouts = createPipeline9ExactPathKeepouts(problem)
    const currentPath = [
      section.start,
      ...route.route.slice(section.firstIndex + 1, section.lastIndex),
      section.end,
    ]
    if (isPipeline9ExactPathClear(currentPath, keepouts)) return routeWhenClear
    const path = routePipeline9ExactPath(problem, keepouts)
    if (!path) return undefined

    const firstPoint = route.route[section.firstIndex]!
    const lastPoint = route.route[section.lastIndex]!
    const pathStart = path[0]!
    const pathEnd = path[path.length - 1]!
    // Drop path ends that repeat the route points kept around the section.
    const startsAtFirstPoint =
      pathStart.z === firstPoint.z &&
      Math.hypot(pathStart.x - firstPoint.x, pathStart.y - firstPoint.y) <
        POINT_EPSILON_MM
    const endsAtLastPoint =
      pathEnd.z === lastPoint.z &&
      Math.hypot(pathEnd.x - lastPoint.x, pathEnd.y - lastPoint.y) <
        POINT_EPSILON_MM
    const newPoints: RoutePoint[] = path
      .slice(startsAtFirstPoint ? 1 : 0, endsAtLastPoint ? -1 : path.length)
      .map((point) =>
        section.hasPointWidths
          ? { ...point, traceThickness: section.traceWidth }
          : point,
      )
    const points = [
      ...route.route.slice(0, section.firstIndex + 1),
      ...newPoints,
      ...route.route.slice(section.lastIndex),
    ]
    const vias: HighDensityRoute["vias"] = []
    for (let pointIndex = 1; pointIndex < points.length; pointIndex++) {
      const point = points[pointIndex]!
      if (point.z !== points[pointIndex - 1]!.z) {
        vias.push({ x: point.x, y: point.y })
      }
    }
    return { ...route, route: points, vias }
  }

  /**
   * All routes after the attempt, or undefined when it finds no path. With a
   * blocker, the route is routed as if the blocker's part in the window were
   * gone, and the blocker then around the route's new path.
   */
  private getRoutesWithReroute({
    errorCenter,
    routeIndex,
    blockerIndex,
    windowSize,
  }: RerouteAttempt): HighDensityRoute[] | undefined {
    const { bounds, boardEdgeClearance } = this.problem
    const cutIndexes =
      blockerIndex === undefined ? [routeIndex] : [routeIndex, blockerIndex]
    const edgeInset =
      boardEdgeClearance +
      Math.max(
        ...cutIndexes.map((cutIndex) => this.routes[cutIndex]!.traceThickness),
      ) /
        2
    const window: Pipeline9Bounds = {
      minX: Math.max(bounds.minX + edgeInset, errorCenter.x - windowSize / 2),
      maxX: Math.min(bounds.maxX - edgeInset, errorCenter.x + windowSize / 2),
      minY: Math.max(bounds.minY + edgeInset, errorCenter.y - windowSize / 2),
      maxY: Math.min(bounds.maxY - edgeInset, errorCenter.y + windowSize / 2),
    }
    const cutSections = new Map<number, RouteSection>()
    for (const cutIndex of cutIndexes) {
      const section = this.getRouteSection({
        route: this.routes[cutIndex]!,
        center: errorCenter,
        window,
      })
      if (!section) return undefined
      cutSections.set(cutIndex, section)
    }
    // A section that keeps every clearance is not what the error is about.
    const route = this.getReroutedRoute({
      routes: this.routes,
      routeIndex,
      cutSections,
      window,
      routeWhenClear: undefined,
    })
    if (!route) return undefined
    const routes = this.routes.map((otherRoute, otherIndex) =>
      otherIndex === routeIndex ? route : otherRoute,
    )
    if (blockerIndex === undefined) return routes
    const blocker = this.getReroutedRoute({
      routes,
      routeIndex: blockerIndex,
      cutSections: new Map([[blockerIndex, cutSections.get(blockerIndex)!]]),
      window,
      routeWhenClear: routes[blockerIndex]!,
    })
    if (!blocker) return undefined
    return routes.map((otherRoute, otherIndex) =>
      otherIndex === blockerIndex ? blocker : otherRoute,
    )
  }
}
