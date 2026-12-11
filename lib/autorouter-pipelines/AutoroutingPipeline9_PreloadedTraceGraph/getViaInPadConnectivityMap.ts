import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { Obstacle, SimpleRouteJson } from "lib/types"

/** An id that a routing problem uses for its copper and connections. */
type ConnectivityId = Obstacle["connectedTo"][number]

/**
 * Which copper of a routing problem belongs to one net, from ids only. A pad
 * lists every id of its net in `connectedTo`, so one obstacle joins its whole
 * net. A connection joins its names, its source trace and its terminals; a
 * routed trace joins its id, its connection, its source trace and the points
 * it connects. Unlike getConnectivityMapFromSimpleRouteJson, copper at nearby
 * positions is never joined: two stacked pads of different nets stay apart.
 */
export function getViaInPadConnectivityMap(
  srj: Pick<SimpleRouteJson, "obstacles" | "connections" | "traces">,
): ConnectivityMap {
  const connMap = new ConnectivityMap({})
  const obstacleIdGroups = srj.obstacles.map((obstacle) => obstacle.connectedTo)
  const connectionIdGroups = srj.connections.map((connection) =>
    [
      connection.name,
      connection.netConnectionName,
      connection.rootConnectionName,
      ...(connection.mergedConnectionNames ?? []),
      connection.source_trace_id,
      ...connection.pointsToConnect.flatMap((point) => [
        point.pcb_port_id,
        point.pointId,
      ]),
    ].filter((id): id is ConnectivityId => Boolean(id)),
  )
  const traceIdGroups = (srj.traces ?? []).map((trace) =>
    [
      trace.pcb_trace_id,
      trace.connection_name,
      trace.source_trace_id,
      ...(trace.connectsTo ?? []),
    ].filter((id): id is ConnectivityId => Boolean(id)),
  )
  connMap.addConnections(
    [...obstacleIdGroups, ...connectionIdGroups, ...traceIdGroups].filter(
      (idGroup) => idGroup.length > 0,
    ),
  )
  return connMap
}
