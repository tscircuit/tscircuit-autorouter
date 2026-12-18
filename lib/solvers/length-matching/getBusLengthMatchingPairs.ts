import type { LengthMatchingPair } from "@tscircuit/length-matching-solver"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type { MatchingBus } from "../length-matching-post-processing-solver"
import { getBusMemberLengths } from "./getBusMemberLengths"

export const getBusLengthMatchingPairs = (
  buses: MatchingBus[],
  routes: HighDensityRoute[],
): LengthMatchingPair[] =>
  buses.flatMap((bus) => {
    const maxLengthSkew = bus.maxLengthSkew
    if (maxLengthSkew === undefined || bus.connectionNames.length < 2) return []
    const memberLengths = getBusMemberLengths(bus, { routes, stage: "input" })
    const longestMember = memberLengths.reduce((longest, member) =>
      member.length > longest.length ? member : longest,
    )
    return memberLengths
      .filter(
        (member) => member.connectionName !== longestMember.connectionName,
      )
      .map(
        ({ connectionName }): LengthMatchingPair => ({
          connectionNames: [connectionName, longestMember.connectionName],
          lengthTolerance: maxLengthSkew,
        }),
      )
  })
