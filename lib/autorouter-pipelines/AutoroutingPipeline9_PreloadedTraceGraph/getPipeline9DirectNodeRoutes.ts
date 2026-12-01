import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type {
  HighDensityIntraNodeRoute,
  HighDensityRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { getOddSampleCount, type SampleSpacing } from "./getOddSampleCount"
import { getPipeline9PadClearanceDeficit } from "./getPipeline9PadClearanceDeficit"
import {
  arePipeline9RoutesOnSameNet,
  doPipeline9RoutesHaveCopperConflict,
} from "./pipeline9FixedRouteCopper"

type Point = { x: number; y: number }
type ConnectionName = PortPoint["connectionName"]

type DirectNodeRoutesParams = {
  node: NodeWithPortPoints
  /** Earlier copper close enough to the node to constrain it. */
  nearbyRoutes: HighDensityRoute[]
  /** Board obstacles close enough to the node to constrain it. */
  nearbyObstacles: Obstacle[]
  connMap: ConnectivityMap
  traceWidth: number
  viaDiameter: number
  /** Required copper-to-copper gap in mm. */
  clearance: number
  /** Required via-to-pad gap in mm. */
  viaToPadClearance: number
  layerCount: number
  allowBlindAndBuriedVias: boolean
}

/** Via sites are tried about 0.05 mm apart, always including the centre. */
const VIA_SITE_SPACING: SampleSpacing = {
  spacingMm: 0.05,
  maxSamplesPerSide: 15,
}

/**
 * Routes a node whose every connection can run straight between its two
 * ports, through one via when the ports sit on different layers. Clearance is
 * tested exactly, so it accepts corridors and via sites with less slack than
 * a grid search can resolve (a trace between two via lands, or the one legal
 * via centre between four balls, at BGA pitch).
 *
 * Returns undefined when a connection needs a bend or changes layer at a
 * terminal. Coordinates are board-world mm.
 */
export function getPipeline9DirectNodeRoutes(
  params: DirectNodeRoutesParams,
): HighDensityIntraNodeRoute[] | undefined {
  const { node } = params
  const portPairs = getPortPairs(node)
  if (!portPairs) return undefined
  for (const [start, end] of portPairs) {
    const changesLayer = start.z !== end.z
    if (
      changesLayer
        ? start.pcb_port_id !== undefined || end.pcb_port_id !== undefined
        : Math.hypot(end.x - start.x, end.y - start.y) <= 1e-9
    ) {
      return undefined
    }
  }
  // A layer change has the fewest legal placements, so it chooses first.
  portPairs.sort(
    ([startA, endA], [startB, endB]) =>
      Number(startB.z !== endB.z) - Number(startA.z !== endA.z),
  )
  const viaSites = portPairs.some(([start, end]) => start.z !== end.z)
    ? getCandidateViaSites(params)
    : []
  const routes: HighDensityIntraNodeRoute[] = []
  for (const [start, end] of portPairs) {
    const route = getCandidateRoutes({ start, end, viaSites, routes, params })
      .sort((a, b) => getRouteLength(a) - getRouteLength(b))
      .find((candidate) =>
        isRouteClear({ route: candidate, placedRoutes: routes }, params),
      )
    if (!route) return undefined
    routes.push(route)
  }
  return routes
}

/** The planned entry and exit of every pass through the node. */
function getPortPairs(
  node: NodeWithPortPoints,
): [PortPoint, PortPoint][] | undefined {
  if (node.portPointsInPairs?.length) return [...node.portPointsInPairs]
  const portPointsByConnectionName = new Map<ConnectionName, PortPoint[]>()
  for (const portPoint of node.portPoints) {
    const portPoints = portPointsByConnectionName.get(portPoint.connectionName)
    if (portPoints) portPoints.push(portPoint)
    else portPointsByConnectionName.set(portPoint.connectionName, [portPoint])
  }
  const portPairs: [PortPoint, PortPoint][] = []
  for (const portPoints of portPointsByConnectionName.values()) {
    if (portPoints.length !== 2) return undefined
    portPairs.push([portPoints[0]!, portPoints[1]!])
  }
  return portPairs
}

/** Grid points of the node plus the points midway between nearby pads. */
function getCandidateViaSites({
  node,
  nearbyObstacles,
}: DirectNodeRoutesParams): Point[] {
  const minX = node.center.x - node.width / 2
  const minY = node.center.y - node.height / 2
  const columns = getOddSampleCount(node.width, VIA_SITE_SPACING)
  const rows = getOddSampleCount(node.height, VIA_SITE_SPACING)
  const sites: Point[] = []
  for (let column = 0; column < columns; column++) {
    for (let row = 0; row < rows; row++) {
      sites.push({
        x: minX + ((column + 0.5) * node.width) / columns,
        y: minY + ((row + 0.5) * node.height) / rows,
      })
    }
  }
  // Between pads on a grid the only legal centre is the one equidistant
  // from them, which a sample grid misses unless the node is centred on it.
  for (const [obstacleIndex, obstacle] of nearbyObstacles.entries()) {
    for (const other of nearbyObstacles.slice(obstacleIndex + 1)) {
      const site = {
        x: (obstacle.center.x + other.center.x) / 2,
        y: (obstacle.center.y + other.center.y) / 2,
      }
      if (
        Math.abs(site.x - node.center.x) <= node.width / 2 &&
        Math.abs(site.y - node.center.y) <= node.height / 2
      ) {
        sites.push(site)
      }
    }
  }
  return sites
}

/** The straight route, or one route per via site for a layer change. */
function getCandidateRoutes({
  start,
  end,
  viaSites,
  routes,
  params,
}: {
  start: PortPoint
  end: PortPoint
  viaSites: Point[]
  routes: HighDensityIntraNodeRoute[]
  params: DirectNodeRoutesParams
}): HighDensityIntraNodeRoute[] {
  const route = {
    connectionName: start.connectionName,
    rootConnectionName: start.rootConnectionName,
    traceThickness: params.traceWidth,
    viaDiameter: params.viaDiameter,
    // Later stages assign a route to its node by this id.
    regionId: params.node.capacityMeshNodeId,
  }
  const startPoint = { x: start.x, y: start.y, z: start.z }
  const endPoint = { x: end.x, y: end.y, z: end.z }
  if (start.z === end.z) {
    return [{ ...route, route: [startPoint, endPoint], vias: [] }]
  }
  // Vias of one net either coincide or keep the full via spacing, so a via
  // this net already placed in the node comes first.
  const sameNetVias = routes
    .filter((other) =>
      arePipeline9RoutesOnSameNet(
        { left: route, right: other },
        params.connMap,
      ),
    )
    .flatMap((other) => other.vias)
  return [...sameNetVias, ...viaSites].map((site) => ({
    ...route,
    route: [
      startPoint,
      { x: site.x, y: site.y, z: start.z },
      { x: site.x, y: site.y, z: end.z },
      endPoint,
    ].filter(
      (point, pointIndex, points) =>
        pointIndex === 0 ||
        point.z !== points[pointIndex - 1]!.z ||
        Math.hypot(
          point.x - points[pointIndex - 1]!.x,
          point.y - points[pointIndex - 1]!.y,
        ) > 1e-9,
    ),
    vias: [{ x: site.x, y: site.y }],
  }))
}

function getRouteLength(route: HighDensityIntraNodeRoute): number {
  let length = 0
  for (let pointIndex = 1; pointIndex < route.route.length; pointIndex++) {
    const previous = route.route[pointIndex - 1]!
    const point = route.route[pointIndex]!
    length += Math.hypot(point.x - previous.x, point.y - previous.y)
  }
  return length
}

/** Exact clearance of one candidate against copper, pads and placed routes. */
function isRouteClear(
  {
    route,
    placedRoutes,
  }: {
    route: HighDensityIntraNodeRoute
    placedRoutes: HighDensityIntraNodeRoute[]
  },
  {
    nearbyRoutes,
    nearbyObstacles,
    connMap,
    viaDiameter,
    clearance,
    viaToPadClearance,
    layerCount,
    allowBlindAndBuriedVias,
  }: DirectNodeRoutesParams,
): boolean {
  for (const other of [...nearbyRoutes, ...placedRoutes]) {
    if (arePipeline9RoutesOnSameNet({ left: route, right: other }, connMap)) {
      const hasCrowdedVia = route.vias.some((via) =>
        other.vias.some((otherVia) => {
          const distance = Math.hypot(via.x - otherVia.x, via.y - otherVia.y)
          return distance > 1e-9 && distance < viaDiameter + clearance
        }),
      )
      if (hasCrowdedVia) return false
      continue
    }
    const hasCopperConflict = doPipeline9RoutesHaveCopperConflict({
      left: route,
      right: other,
      clearance,
      layerCount,
      allowBlindAndBuriedVias,
    })
    if (hasCopperConflict) return false
  }
  const padClearanceDeficit = getPipeline9PadClearanceDeficit({
    route,
    obstacles: nearbyObstacles,
    connMap,
    traceClearance: clearance,
    viaToPadClearance,
    layerCount,
    allowBlindAndBuriedVias,
  })
  if (padClearanceDeficit > 0) return false
  return true
}
