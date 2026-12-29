import { isExistingMultilayerObstacle } from "lib/utils/isExistingMultilayerObstacle"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import type {
  Obstacle,
  SimpleRouteConnection,
  SimplifiedPcbTraces,
} from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { convertHdRouteToSimplifiedRoute } from "./convertHdRouteToSimplifiedRoute"

export interface ConvertHdRoutesOptions {
  connections: SimpleRouteConnection[]
  originalConnections: SimpleRouteConnection[]
  hdRoutes: HighDensityRoute[]
  layerCount: number
  obstacles: Obstacle[]
  defaultViaHoleDiameter: number
  connMap: ConnectivityMap
}

type StaticConvertHdRoutesOptions = Omit<ConvertHdRoutesOptions, "hdRoutes">

type PreparedConnection = {
  connection: SimpleRouteConnection
  connectsTo: string[]
  outputConnectionName: string
}

export const createHdRoutesToSimplifiedPcbTracesConverter = ({
  connections,
  originalConnections,
  layerCount,
  obstacles,
  defaultViaHoleDiameter,
  connMap,
}: StaticConvertHdRoutesOptions): ((
  hdRoutes: HighDensityRoute[],
) => SimplifiedPcbTraces) => {
  const netConnectionNameByOriginalConnectionName = new Map<
    string,
    string | undefined
  >()
  for (const connection of originalConnections) {
    if (!netConnectionNameByOriginalConnectionName.has(connection.name)) {
      netConnectionNameByOriginalConnectionName.set(
        connection.name,
        connection.__netConnectionName,
      )
    }
  }

  const preparedConnections: PreparedConnection[] = connections.map(
    (connection) => {
      if (connection.pointsToConnect.length !== 2) {
        throw new Error(
          `Expected routed connection "${connection.name}" to have two points, got ${connection.pointsToConnect.length}`,
        )
      }

      const [startPoint, endPoint] = connection.pointsToConnect
      return {
        connection,
        connectsTo: [startPoint?.pointId, endPoint?.pointId].filter(
          (pointId): pointId is string => Boolean(pointId),
        ),
        outputConnectionName:
          connection.__netConnectionName ??
          netConnectionNameByOriginalConnectionName.get(connection.name) ??
          connection.__rootConnectionNames?.[0] ??
          connection.name,
      }
    },
  )

  const multilayerObstacles = obstacles.filter(
    (obstacle) =>
      isExistingMultilayerObstacle(obstacle) ||
      Boolean(obstacle.circuitJsonMetadata?.pcb_via_id),
  )
  // A connection can name either a terminal or its net. Keep both keys, then
  // check the original connectivity predicate only on the candidate obstacles.
  // A custom connectivity predicate need not be equivalent to net membership.
  const useNetIndex =
    connMap.areIdsConnected === ConnectivityMap.prototype.areIdsConnected
  const obstacleIndicesById = new Map<string, number[]>()
  for (
    let index = 0;
    useNetIndex && index < multilayerObstacles.length;
    index++
  ) {
    for (const id of multilayerObstacles[index]!.connectedTo) {
      const net = connMap.getNetConnectedToId(id)
      for (const key of net && net !== id ? [id, net] : [id]) {
        const indices = obstacleIndicesById.get(key)
        if (!indices) obstacleIndicesById.set(key, [index])
        else if (indices.at(-1) !== index) indices.push(index)
      }
    }
  }
  const connectedObstaclesByConnectionName = new Map<
    string,
    Map<string | undefined, ReadonlyArray<Obstacle>>
  >()
  const getConnectedMultilayerObstacles = (route: HighDensityRoute) => {
    let byRootConnectionName = connectedObstaclesByConnectionName.get(
      route.connectionName,
    )
    if (!byRootConnectionName) {
      byRootConnectionName = new Map()
      connectedObstaclesByConnectionName.set(
        route.connectionName,
        byRootConnectionName,
      )
    }
    const cached = byRootConnectionName.get(route.rootConnectionName)
    if (cached) return cached

    if (!useNetIndex) {
      const connected = multilayerObstacles.filter((obstacle) =>
        isObstacleConnectedToRoute(obstacle, route, connMap),
      )
      byRootConnectionName.set(route.rootConnectionName, connected)
      return connected
    }

    const candidates = new Set<number>()
    for (const id of [route.connectionName, route.rootConnectionName]) {
      if (id === undefined) continue
      for (const index of obstacleIndicesById.get(id) ?? []) {
        candidates.add(index)
      }
      const net = connMap.getNetConnectedToId(id)
      if (net === undefined) continue
      for (const index of obstacleIndicesById.get(net) ?? []) {
        candidates.add(index)
      }
    }
    // The first matching via supplies the terminal metadata. Preserve input order.
    const connected = [...candidates]
      .sort((a, b) => a - b)
      .map((index) => multilayerObstacles[index]!)
      .filter((obstacle) =>
        isObstacleConnectedToRoute(obstacle, route, connMap),
      )
    byRootConnectionName.set(route.rootConnectionName, connected)
    return connected
  }

  return (hdRoutes: HighDensityRoute[]): SimplifiedPcbTraces => {
    const traces: SimplifiedPcbTraces = []
    const routesByConnectionName = new Map<string, HighDensityRoute[]>()
    for (const route of hdRoutes) {
      const connectionRoutes = routesByConnectionName.get(route.connectionName)
      if (connectionRoutes) {
        connectionRoutes.push(route)
      } else {
        routesByConnectionName.set(route.connectionName, [route])
      }
    }

    for (const {
      connection,
      connectsTo,
      outputConnectionName,
    } of preparedConnections) {
      const connectionRoutes = routesByConnectionName.get(connection.name) ?? []

      for (let index = 0; index < connectionRoutes.length; index += 1) {
        const hdRoute = connectionRoutes[index]!
        traces.push({
          type: "pcb_trace",
          pcb_trace_id: `${connection.name}_${index}`,
          connection_name: outputConnectionName,
          __desiredNominalTraceWidth: connection.nominalTraceWidth,
          connectsTo,
          route: convertHdRouteToSimplifiedRoute(hdRoute, layerCount, {
            connectionPoints: connection.pointsToConnect,
            defaultViaHoleDiameter,
            connectedMultilayerObstacles:
              getConnectedMultilayerObstacles(hdRoute),
            connMap,
          }),
        })
      }
    }

    return traces
  }
}

/** Converts high-density routes to traces with their net and terminal identifiers. */
export const convertHdRoutesToSimplifiedPcbTraces = ({
  connections,
  originalConnections,
  hdRoutes,
  layerCount,
  obstacles,
  defaultViaHoleDiameter,
  connMap,
}: ConvertHdRoutesOptions): SimplifiedPcbTraces =>
  createHdRoutesToSimplifiedPcbTracesConverter({
    connections,
    originalConnections,
    layerCount,
    obstacles,
    defaultViaHoleDiameter,
    connMap,
  })(hdRoutes)
