import type { LengthMatchingLane } from "@tscircuit/length-matching-solver"
import type { HighDensityRoute } from "lib/types/high-density-types"

export const includesRoute = (
  lane: LengthMatchingLane,
  route: HighDensityRoute,
): boolean =>
  typeof lane === "string"
    ? (route.rootConnectionName ?? route.connectionName) === lane
    : lane.includes(route.connectionName)
