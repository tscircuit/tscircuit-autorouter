import type { SimpleRouteJson } from "lib/types"

export function hasSurfacePadConnections(srj: SimpleRouteJson): boolean {
  return (
    srj.connections.length > 0 &&
    srj.connections.every(
      (connection) =>
        !connection.isOffBoard &&
        !connection.externallyConnectedPointIds?.length &&
        connection.pointsToConnect.length >= 2 &&
        connection.pointsToConnect.every(
          (point) =>
            point.pcb_port_id &&
            (point.layer === "top" || point.layer === "bottom") &&
            !point.terminalVia,
        ),
    )
  )
}
