import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import Flatbush from "flatbush"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { isPointInRect } from "lib/utils/isPointInRect"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import type { PreloadedHighDensityRoute } from "./convertPreloadedTraceToHdRoutes"

type PreloadedTerminalInput = {
  fixedHdRoutes: PreloadedHighDensityRoute[]
  nodePortPoints: NodeWithPortPoints[]
  connMap: ConnectivityMap
  obstacles: Obstacle[]
  layerCount: number
}

type RectangularPadIndex = {
  pads: Obstacle[]
  spatialIndex: Flatbush | null
}

const PAD_SEARCH_EPSILON_MM = 1e-6

const buildRectangularPadIndex = (
  obstacles: Obstacle[],
): RectangularPadIndex => {
  const pads: Obstacle[] = []
  for (let i = 0; i < obstacles.length; i++) {
    const obstacle = obstacles[i]!
    if (obstacle.type === "rect" && !obstacle.shape) {
      pads.push(obstacle)
    }
  }
  if (pads.length === 0) {
    return { pads, spatialIndex: null }
  }
  const spatialIndex = new Flatbush(pads.length)
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i]!
    const halfWidth = pad.width / 2
    const halfHeight = pad.height / 2
    spatialIndex.add(
      pad.center.x - halfWidth,
      pad.center.y - halfHeight,
      pad.center.x + halfWidth,
      pad.center.y + halfHeight,
    )
  }
  spatialIndex.finish()
  return { pads, spatialIndex }
}

// Match board-world points in mm (+X right, +Y up) to physical terminals.
export const addTerminalPcbPortIds = <Route extends HighDensityRoute>({
  routes,
  portPoints,
  connMap,
}: {
  routes: Route[]
  portPoints: PortPoint[]
  connMap: ConnectivityMap
}): Route[] => {
  const terminalPortsByNet = new Map<string, PortPoint[]>()
  for (let i = 0; i < portPoints.length; i++) {
    const port = portPoints[i]!
    if (port.pcb_port_id === undefined) continue
    const netId =
      connMap.getNetConnectedToId(port.connectionName) ??
      port.rootConnectionName ??
      port.connectionName
    const bucket = terminalPortsByNet.get(netId)
    if (bucket) bucket.push(port)
    else terminalPortsByNet.set(netId, [port])
  }
  if (terminalPortsByNet.size === 0) return routes.slice()
  return routes.map((route): Route => {
    const start = route.route[0]
    const end = route.route.at(-1)
    const netId =
      connMap.getNetConnectedToId(route.connectionName) ??
      route.rootConnectionName ??
      route.connectionName
    const sameNetTerminals = terminalPortsByNet.get(netId)
    if (!sameNetTerminals) return route
    const startTerminal = sameNetTerminals.find(
      (terminal) =>
        start !== undefined &&
        terminal.x === start.x &&
        terminal.y === start.y &&
        terminal.z === start.z,
    )
    const endTerminal = sameNetTerminals.find(
      (terminal) =>
        end !== undefined &&
        terminal.x === end.x &&
        terminal.y === end.y &&
        terminal.z === end.z,
    )

    const startPcbPortId = route.startPcbPortId ?? startTerminal?.pcb_port_id
    const endPcbPortId = route.endPcbPortId ?? endTerminal?.pcb_port_id
    if (
      startPcbPortId === route.startPcbPortId &&
      endPcbPortId === route.endPcbPortId
    ) {
      return route
    }
    return { ...route, startPcbPortId, endPcbPortId }
  })
}

function isRouteInsideConnectedPad(
  route: PreloadedHighDensityRoute,
  { connMap, layerCount }: PreloadedTerminalInput,
  padIndex: RectangularPadIndex,
): boolean {
  const hasTerminal =
    route.startPcbPortId !== undefined || route.endPcbPortId !== undefined
  if (!hasTerminal || route.vias.length > 0 || !padIndex.spatialIndex) {
    return false
  }
  if (route.route.length === 0) {
    return padIndex.pads.some((pad) =>
      isObstacleConnectedToRoute(pad, route, connMap),
    )
  }
  const firstPoint = route.route[0]!
  const candidatePadIndices = padIndex.spatialIndex.search(
    firstPoint.x - PAD_SEARCH_EPSILON_MM,
    firstPoint.y - PAD_SEARCH_EPSILON_MM,
    firstPoint.x + PAD_SEARCH_EPSILON_MM,
    firstPoint.y + PAD_SEARCH_EPSILON_MM,
  )
  for (let i = 0; i < candidatePadIndices.length; i++) {
    const obstacle = padIndex.pads[candidatePadIndices[i]!]!
    const isInsidePad = route.route.every(
      (point) =>
        obstacle.layers.includes(mapZToLayerName(point.z, layerCount)) &&
        isPointInRect(point, obstacle),
    )
    if (!isInsidePad) continue
    if (isObstacleConnectedToRoute(obstacle, route, connMap)) return true
  }
  return false
}

export function preparePreloadedTerminalRoutes(
  input: PreloadedTerminalInput,
): PreloadedHighDensityRoute[] {
  const routes = addTerminalPcbPortIds({
    routes: input.fixedHdRoutes,
    portPoints: input.nodePortPoints.flatMap((node) => node.portPoints),
    connMap: input.connMap,
  })
  const padIndex = buildRectangularPadIndex(input.obstacles)
  if (!padIndex.spatialIndex) return routes
  return routes.map((route): PreloadedHighDensityRoute => {
    if (!isRouteInsideConnectedPad(route, input, padIndex)) return route
    // This path is component copper; regional repair must preserve it.
    return { ...route, isThroughObstacle: true }
  })
}
