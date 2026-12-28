import type { SimpleRouteJson } from "lib/types"

/** Search radius only. The actual gap is resolved for each pair of objects. */
export function getMaxTraceClearance(srj: SimpleRouteJson): number {
  let maximum = 0
  for (const copper of [srj.connections, srj.traces ?? [], srj.obstacles]) {
    for (const item of copper) {
      maximum = Math.max(maximum, item.minTraceClearance ?? 0)
    }
  }
  return maximum
}
