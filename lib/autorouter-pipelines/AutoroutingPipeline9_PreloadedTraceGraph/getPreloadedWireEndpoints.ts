import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { PreloadedTracePortAssignment } from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"
import type { SimpleRouteJson } from "lib/types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"

/** A fanout can end inside a mesh region, beyond its last boundary crossing. */
export function getPreloadedWireEndpoints({
  srj,
  connMap,
}: {
  srj: SimpleRouteJson
  connMap: ConnectivityMap
}): PreloadedTracePortAssignment[] {
  const endpoints: PreloadedTracePortAssignment[] = []
  for (const trace of srj.traces ?? []) {
    if (trace.route.length < 2) continue
    const fixedNetId =
      connMap.getNetConnectedToId(trace.connection_name) ?? trace.connection_name
    for (const routePosition of [0, trace.route.length - 1]) {
      const point = trace.route[routePosition]!
      if (point.route_type !== "wire") continue
      endpoints.push({
        traceId: trace.pcb_trace_id,
        fixedNetId,
        isFixed: trace.isFixed,
        routePosition,
        tracePoint: { x: point.x, y: point.y },
        z: mapLayerNameToZ(point.layer, srj.layerCount),
      })
    }
  }
  return endpoints
}
