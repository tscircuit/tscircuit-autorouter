import { getViaLayers } from "high-density-repair03/lib"
import type {
  ConnectionPoint,
  SimpleRouteConnection,
  SimpleRouteJson,
} from "lib/types"
import { getConnectionPointLayers } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

/** A fixed trace is already a path from its terminal to each of its vias. */
export function getConnectionWithPreloadedViaAttachments({
  connection,
  inputSrj,
}: {
  connection: SimpleRouteConnection
  inputSrj: SimpleRouteJson
}): SimpleRouteConnection {
  if (!inputSrj.traces?.length || connection.path?.length) return connection
  if (connection.pointsToConnect.length !== 2) return connection
  const connMap = getConnectivityMapFromSimpleRouteJson(inputSrj)
  const rootConnectionName =
    connection.__rootConnectionNames?.[0] ?? connection.name
  const pointsToConnect = connection.pointsToConnect.map(
    (point, index): ConnectionPoint => {
      // A declared breakout exit must stay the endpoint of its saved route.
      if (!point.pcb_port_id) return point
      const other = connection.pointsToConnect[1 - index]!
      const otherLayers = getConnectionPointLayers(other)
      let closest = point
      let closestNeedsVia = !getConnectionPointLayers(point).some(
        (layer): boolean => otherLayers.includes(layer),
      )
      let closestDistance = Math.hypot(point.x - other.x, point.y - other.y)
      for (const trace of inputSrj.traces!) {
        if (!trace.isFixed) continue
        if (
          !connMap.areIdsConnected(trace.connection_name, rootConnectionName)
        ) {
          continue
        }
        const touchesTerminal = [trace.route[0], trace.route.at(-1)].some(
          (endpoint): boolean =>
            endpoint?.route_type === "wire" &&
            getConnectionPointLayers(point).includes(endpoint.layer) &&
            Math.hypot(endpoint.x - point.x, endpoint.y - point.y) <= 1e-8,
        )
        if (!touchesTerminal) continue
        for (const [viaIndex, via] of trace.route.entries()) {
          if (via.route_type !== "via") continue
          // Signal entry and exit layers do not limit a through-hole barrel.
          const viaLayers =
            via.layers ??
            getViaLayers(
              inputSrj.allowBlindAndBuriedVias
                ? via
                : { from_layer: "top", to_layer: "bottom" },
              inputSrj.layerCount,
            )
          const layer = otherLayers.find((layer): boolean =>
            viaLayers.includes(layer),
          )
          if (layer === undefined) continue
          const distance = Math.hypot(via.x - other.x, via.y - other.y)
          // Reuse an existing transition before requesting another drill.
          if (!closestNeedsVia && distance >= closestDistance - 1e-8) continue
          closestNeedsVia = false
          closest = {
            x: via.x,
            y: via.y,
            layer,
            pointId: `${trace.pcb_trace_id}:via:${viaIndex}:${layer}`,
          }
          closestDistance = distance
        }
      }
      return closest
    },
  )
  return { ...connection, pointsToConnect }
}
