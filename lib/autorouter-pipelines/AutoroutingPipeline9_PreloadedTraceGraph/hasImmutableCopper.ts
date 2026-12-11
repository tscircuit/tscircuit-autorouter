import type { SimpleRouteJson } from "lib/types"

/**
 * True when the board carries copper the router may not move: a trace saved
 * as fixed. Only then do the stages that plan, route and repair exactly
 * around such copper have anything to work on.
 */
export function hasImmutableCopper(srj: SimpleRouteJson): boolean {
  return srj.traces?.some((trace) => trace.isFixed === true) === true
}
