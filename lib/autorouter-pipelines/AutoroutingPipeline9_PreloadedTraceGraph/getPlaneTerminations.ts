import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

type TraceId = SimplifiedPcbTrace["pcb_trace_id"]
type End = "start" | "end"

/** Only the end of a via on its own plane is a terminal. A through barrel
 * crossing another layer, or a via in a cutout, is not a plane connection. */
export function getPlaneTerminations({
  obstacles,
  traces,
}: SimpleRouteJson): Map<TraceId, Set<End>> {
  const result = new Map<TraceId, Set<End>>()
  const pours = obstacles.filter((o) => o.isCopperPour)
  if (!pours.length) return result
  for (const trace of traces ?? []) {
    const { route, connection_name } = trace
    if (!connection_name || !trace.isFixed) continue
    for (const end of ["start", "end"] as const) {
      const wire = end === "start" ? route[0] : route.at(-1)
      const via = end === "start" ? route[1] : route.at(-2)
      if (wire?.route_type !== "wire" || via?.route_type !== "via") continue
      const layer = end === "start" ? via.from_layer : via.to_layer
      if (wire.layer !== layer || wire.x !== via.x || wire.y !== via.y) continue
      const contact = pours.some(
        (pour) =>
          pour.layers.includes(layer) &&
          !pour.ccwRotationDegrees &&
          pour.shape !== "circle" &&
          Math.abs(wire.x - pour.center.x) <= pour.width / 2 &&
          Math.abs(wire.y - pour.center.y) <= pour.height / 2 &&
          pour.connectedTo.includes(connection_name),
      )
      if (!contact) continue
      const ends = result.get(trace.pcb_trace_id) ?? new Set<End>()
      ends.add(end)
      result.set(trace.pcb_trace_id, ends)
    }
  }
  return result
}
