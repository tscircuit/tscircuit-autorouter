import type { HighDensityRoute } from "lib/types/high-density-types"
import type { MatchingBus } from "../length-matching-post-processing-solver"
import { getBusMemberLengths } from "./getBusMemberLengths"

export const assertBusLengthSkew = (
  buses: MatchingBus[],
  routes: HighDensityRoute[],
): void => {
  for (const bus of buses) {
    if (bus.maxLengthSkew === undefined || bus.connectionNames.length < 2)
      continue
    const lengths = getBusMemberLengths(bus, { routes, stage: "output" }).map(
      ({ length }) => length,
    )
    const routedSkew = Math.max(...lengths) - Math.min(...lengths)
    if (routedSkew > bus.maxLengthSkew + 1e-6)
      throw new Error(
        `Length matching: bus "${bus.busId}" routed length skew ${routedSkew.toFixed(4)}mm exceeds ${bus.maxLengthSkew.toFixed(4)}mm`,
      )
  }
}
