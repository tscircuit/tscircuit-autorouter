import type { SimpleRouteJson } from "lib/types"

/**
 * True when the board carries copper the router may not move: a trace saved
 * as fixed. Only then do the stages that plan, route and repair exactly
 * around such copper have anything to work on.
 */
export function hasImmutableCopper(
  srj: Pick<SimpleRouteJson, "traces">,
): boolean {
  return srj.traces?.some((trace) => trace.isFixed === true) === true
}

/** Widening must preserve the clearance required when repairing fixed copper. */
export function getPreloadedTraceClearanceSettings(
  traces: SimpleRouteJson["traces"],
): {
  hasFixedPreloadedTraces: boolean
  clearanceTolerance: number | undefined
} {
  const hasFixedPreloadedTraces = hasImmutableCopper({ traces })
  return {
    hasFixedPreloadedTraces,
    clearanceTolerance: hasFixedPreloadedTraces ? 1e-8 : undefined,
  }
}
