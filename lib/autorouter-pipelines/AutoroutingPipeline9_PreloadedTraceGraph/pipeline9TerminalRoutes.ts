import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { isPointInRect } from "lib/utils/isPointInRect"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import RBush from "rbush"
import type { PreloadedHighDensityRoute } from "./convertPreloadedTraceToHdRoutes"

type PreloadedTerminalInput = {
  fixedHdRoutes: PreloadedHighDensityRoute[]
  nodePortPoints: NodeWithPortPoints[]
  connMap: ConnectivityMap
  obstacles: Obstacle[]
  layerCount: number
}

type IndexedRectPad = {
  obstacle: Obstacle
  minX: number
  minY: number
  maxX: number
  maxY: number
}

const getPortCoordKey = (point: { x: number; y: number; z: number }): string =>
  `${point.x},${point.y},${point.z}`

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
  const terminalsByNetAndCoord = new Map<string, Map<string, PortPoint>>()
  for (const port of portPoints) {
    if (port.pcb_port_id === undefined) continue
    const netId =
      connMap.getNetConnectedToId(port.connectionName) ??
      port.rootConnectionName ??
      port.connectionName
    let coordMap = terminalsByNetAndCoord.get(netId)
    if (!coordMap) {
      coordMap = new Map()
      terminalsByNetAndCoord.set(netId, coordMap)
    }
    const coordKey = getPortCoordKey(port)
    if (!coordMap.has(coordKey)) {
      coordMap.set(coordKey, port)
    }
  }

  return routes.map((route): Route => {
    if (
      route.startPcbPortId !== undefined &&
      route.endPcbPortId !== undefined
    ) {
      return route
    }
    const start = route.route[0]
    const end = route.route.at(-1)
    const netId =
      connMap.getNetConnectedToId(route.connectionName) ??
      route.rootConnectionName ??
      route.connectionName
    const coordMap = terminalsByNetAndCoord.get(netId)
    const startTerminal =
      route.startPcbPortId === undefined && start !== undefined
        ? coordMap?.get(getPortCoordKey(start))
        : undefined
    const endTerminal =
      route.endPcbPortId === undefined && end !== undefined
        ? coordMap?.get(getPortCoordKey(end))
        : undefined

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

function buildRectPadIndex(obstacles: Obstacle[]): RBush<IndexedRectPad> {
  const entries: IndexedRectPad[] = []
  for (const obstacle of obstacles) {
    const isRectangularPad = obstacle.type === "rect" && !obstacle.shape
    if (!isRectangularPad) continue
    entries.push({
      obstacle,
      minX: obstacle.center.x - obstacle.width / 2,
      maxX: obstacle.center.x + obstacle.width / 2,
      minY: obstacle.center.y - obstacle.height / 2,
      maxY: obstacle.center.y + obstacle.height / 2,
    })
  }
  return new RBush<IndexedRectPad>().load(entries)
}

function isRouteInsideConnectedPad(
  route: PreloadedHighDensityRoute,
  {
    connMap,
    layerCount,
    rectPadIndex,
  }: Pick<PreloadedTerminalInput, "connMap" | "layerCount"> & {
    rectPadIndex: RBush<IndexedRectPad>
  },
): boolean {
  const hasTerminal =
    route.startPcbPortId !== undefined || route.endPcbPortId !== undefined
  const firstPoint = route.route[0]
  if (!hasTerminal || route.vias.length > 0 || !firstPoint) return false
  // Any rectangular pad enclosing the full route must contain its first point.
  const candidates = rectPadIndex.search({
    minX: firstPoint.x,
    maxX: firstPoint.x,
    minY: firstPoint.y,
    maxY: firstPoint.y,
  })
  for (const { obstacle } of candidates) {
    if (!isObstacleConnectedToRoute(obstacle, route, connMap)) continue
    const isInsidePad = route.route.every(
      (point) =>
        obstacle.layers.includes(mapZToLayerName(point.z, layerCount)) &&
        isPointInRect(point, obstacle),
    )
    if (isInsidePad) return true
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
  const rectPadIndex = buildRectPadIndex(input.obstacles)
  return routes.map((route): PreloadedHighDensityRoute => {
    if (
      !isRouteInsideConnectedPad(route, {
        connMap: input.connMap,
        layerCount: input.layerCount,
        rectPadIndex,
      })
    ) {
      return route
    }
    // This path is component copper; regional repair must preserve it.
    return { ...route, isThroughObstacle: true }
  })
}
