import type { SimpleRouteJson } from "lib/types"

/** A via-specific rule cannot weaken the board's general pad-copper rule. */
export const getViaToPadClearance = (
  srj: Pick<
    SimpleRouteJson,
    "minViaEdgeToPadEdgeClearance" | "minPadEdgeToPadEdgeClearance"
  >,
): number | undefined => {
  const viaClearance =
    typeof srj.minViaEdgeToPadEdgeClearance === "number" &&
    Number.isFinite(srj.minViaEdgeToPadEdgeClearance)
      ? srj.minViaEdgeToPadEdgeClearance
      : undefined
  const padClearance =
    typeof srj.minPadEdgeToPadEdgeClearance === "number" &&
    Number.isFinite(srj.minPadEdgeToPadEdgeClearance)
      ? srj.minPadEdgeToPadEdgeClearance
      : undefined

  if (viaClearance === undefined) return padClearance
  return Math.max(viaClearance, padClearance ?? 0)
}
