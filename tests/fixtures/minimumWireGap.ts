import { segmentToSegmentMinDistance } from "@tscircuit/math-utils"
import type { SimplifiedPcbTrace } from "lib/types"

/** Independent edge-to-edge measurement for single-layer wire fixtures. */
export function minimumWireGap(
  left: SimplifiedPcbTrace,
  right: SimplifiedPcbTrace,
): number {
  let minimum = Infinity
  for (let i = 1; i < left.route.length; i++) {
    for (let j = 1; j < right.route.length; j++) {
      const a = left.route[i - 1]!
      const b = left.route[i]!
      const c = right.route[j - 1]!
      const d = right.route[j]!
      if (
        a.route_type !== "wire" ||
        b.route_type !== "wire" ||
        c.route_type !== "wire" ||
        d.route_type !== "wire" ||
        a.layer !== c.layer
      ) {
        throw new Error("Expected continuous wires on the same layer")
      }
      const distance = segmentToSegmentMinDistance(a, b, c, d)
      minimum = Math.min(minimum, distance - a.width / 2 - c.width / 2)
    }
  }
  if (!Number.isFinite(minimum)) throw new Error("Missing wire segments")
  return minimum
}
