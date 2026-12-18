import type { LengthMatchingLane } from "@tscircuit/length-matching-solver"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type { MatchingBus } from "../length-matching-post-processing-solver"
import { includesRoute } from "./includesRoute"

export const getBusMemberLengths = (
  bus: MatchingBus,
  { routes, stage }: { routes: HighDensityRoute[]; stage: "input" | "output" },
): { connectionName: LengthMatchingLane; length: number }[] =>
  bus.connectionNames.map((connectionName) => {
    const matchingRoutes = routes.filter((route) =>
      includesRoute(connectionName, route),
    )
    if (!matchingRoutes.length) {
      const reason = stage === "input" ? "has no" : "lost"
      throw new Error(
        `Length matching: bus "${bus.busId}" ${reason} routed geometry for connection "${connectionName}"`,
      )
    }
    let length = 0
    for (const { route } of matchingRoutes) {
      let routeLength = 0
      for (let i = 1; i < route.length; i++) {
        const point = route[i]!
        const previous = route[i - 1]!
        routeLength += Math.hypot(point.x - previous.x, point.y - previous.y)
      }
      length += routeLength
    }
    return { connectionName, length }
  })
