import type { BgaTrace } from "@tscircuit/bga-escape-routing-solver"
import type { SimpleRouteJson } from "lib/types"
import { hasSurfacePadConnections } from "./hasSurfacePadConnections"

/** This strategy searches rectangular boards for uncoupled signals with fixed copper. */
export function supportsBgaEscapeRouting(
  srj: SimpleRouteJson,
): srj is SimpleRouteJson & { traces: BgaTrace[] } {
  const traces = srj.traces
  if (!traces?.length) return false
  return (
    srj.layerCount >= 3 &&
    !srj.outline?.length &&
    !srj.allowBlindAndBuriedVias &&
    !srj.buses?.length &&
    !srj.differentialPairs?.length &&
    !srj.jumpers?.length &&
    traces.every(
      (trace) =>
        trace.isFixed &&
        trace.route.every(
          (point) => point.route_type === "wire" || point.route_type === "via",
        ),
    ) &&
    srj.obstacles.every(
      (obstacle) =>
        !obstacle.isCopperPour &&
        !obstacle.isNonPlatedHole &&
        !obstacle.isViaKeepout &&
        !obstacle.isFanoutSourceKeepout,
    ) &&
    hasSurfacePadConnections(srj)
  )
}
