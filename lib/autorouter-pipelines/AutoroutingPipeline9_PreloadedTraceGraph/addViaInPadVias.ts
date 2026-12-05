import type { SimplifiedPcbTrace } from "lib/types"
import type { ViaInPadTerminal } from "./ViaInPadTerminalSolver"

type RoutePoint = SimplifiedPcbTrace["route"][number]
type WireRoutePoint = Extract<RoutePoint, { route_type: "wire" }>
type ViaRoutePoint = Extract<RoutePoint, { route_type: "via" }>

/** Positions closer than this, in mm, are the same. */
const VIA_IN_PAD_EPSILON = 1e-6

/**
 * The pad-layer wire point and the via that join one end of a route to its
 * pad, in route order: the via runs from the layer the route travels on
 * first. Null when the route end needs no via.
 */
function getViaInPadJoin(
  routeEnd: { routePoint: RoutePoint | undefined; end: "start" | "end" },
  viaInPadTerminals: readonly ViaInPadTerminal[],
): RoutePoint[] | null {
  const { routePoint, end } = routeEnd
  if (routePoint?.route_type !== "wire") return null
  const terminal = viaInPadTerminals.find(
    (candidate) =>
      Math.hypot(candidate.x - routePoint.x, candidate.y - routePoint.y) <
      VIA_IN_PAD_EPSILON,
  )
  if (!terminal || terminal.padLayer === routePoint.layer) return null
  const padPoint: WireRoutePoint = {
    route_type: "wire",
    x: terminal.x,
    y: terminal.y,
    layer: terminal.padLayer,
    width: routePoint.width,
  }
  const via: ViaRoutePoint = {
    route_type: "via",
    x: terminal.x,
    y: terminal.y,
    // The via runs from the layer the route travels on first.
    from_layer: routePoint.layer,
    to_layer: terminal.padLayer,
    via_diameter: terminal.viaDiameter,
    via_hole_diameter: terminal.viaHoleDiameter,
  }
  if (end === "end") return [via, padPoint]
  return [
    padPoint,
    { ...via, from_layer: terminal.padLayer, to_layer: routePoint.layer },
  ]
}

/**
 * Drills the offered via-in-pad terminals that a route actually entered from
 * another layer. A route ending on the pad's own layer needs no via and is
 * left unchanged.
 */
export function addViaInPadVias(
  traces: SimplifiedPcbTrace[],
  viaInPadTerminals: readonly ViaInPadTerminal[],
): SimplifiedPcbTrace[] {
  if (viaInPadTerminals.length === 0) return traces
  return traces.map((trace) => {
    const startJoin = getViaInPadJoin(
      { routePoint: trace.route[0], end: "start" },
      viaInPadTerminals,
    )
    const endJoin = getViaInPadJoin(
      { routePoint: trace.route.at(-1), end: "end" },
      viaInPadTerminals,
    )
    if (!startJoin && !endJoin) return trace
    return {
      ...trace,
      route: [...(startJoin ?? []), ...trace.route, ...(endJoin ?? [])],
    }
  })
}
