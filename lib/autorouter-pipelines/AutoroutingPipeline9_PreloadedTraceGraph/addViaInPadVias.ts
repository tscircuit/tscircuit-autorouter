import type { SimplifiedPcbTrace } from "lib/types"
import type { ViaInPadTerminal } from "./ViaInPadTerminalSolver"

type RoutePoint = SimplifiedPcbTrace["route"][number]
type WireRoutePoint = Extract<RoutePoint, { route_type: "wire" }>
type ViaRoutePoint = Extract<RoutePoint, { route_type: "via" }>
type ThroughObstacleRoutePoint = Extract<
  RoutePoint,
  { route_type: "through_obstacle" }
>
type BoardPoint = { x: number; y: number }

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

/** True when `point` is inside the square the router reserves for the land. */
function isInViaLand(point: BoardPoint, terminal: ViaInPadTerminal): boolean {
  const reach = terminal.viaDiameter / 2 + VIA_IN_PAD_EPSILON
  return (
    Math.abs(point.x - terminal.x) <= reach &&
    Math.abs(point.y - terminal.y) <= reach
  )
}

/**
 * Drills the offered land that a route changes layers in, partway along. The
 * route reaches the drill at the land's centre, because the round barrel does
 * not fill the corners of the square the router reserves. Other layer changes
 * go through copper that is already plated and stay as they are.
 */
function drillCrossedViaLand(
  transition: ThroughObstacleRoutePoint,
  viaInPadTerminals: readonly ViaInPadTerminal[],
): RoutePoint[] {
  const terminal = viaInPadTerminals.find(
    (candidate) =>
      isInViaLand(transition.start, candidate) &&
      isInViaLand(transition.end, candidate),
  )
  if (!terminal) return [transition]
  const { x, y, viaDiameter, viaHoleDiameter } = terminal
  const { start, end, from_layer, to_layer, width } = transition
  const route: RoutePoint[] = []
  if (Math.hypot(start.x - x, start.y - y) >= VIA_IN_PAD_EPSILON) {
    route.push({ route_type: "wire", x, y, layer: from_layer, width })
  }
  route.push({
    route_type: "via",
    x,
    y,
    from_layer,
    to_layer,
    via_diameter: viaDiameter,
    via_hole_diameter: viaHoleDiameter,
  })
  if (Math.hypot(end.x - x, end.y - y) >= VIA_IN_PAD_EPSILON) {
    route.push({ route_type: "wire", x, y, layer: to_layer, width })
  }
  return route
}

/**
 * Drills every offered via-in-pad terminal that a route changes layers in: at
 * the end of a route that enters the pad from another layer, and wherever a
 * route passes through the land on its way elsewhere. A route that stays on
 * the pad's own layer needs no via and is left unchanged.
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
    const route = trace.route.flatMap((routePoint): RoutePoint[] =>
      routePoint.route_type === "through_obstacle"
        ? drillCrossedViaLand(routePoint, viaInPadTerminals)
        : [routePoint],
    )
    return {
      ...trace,
      route: [...(startJoin ?? []), ...route, ...(endJoin ?? [])],
    }
  })
}
