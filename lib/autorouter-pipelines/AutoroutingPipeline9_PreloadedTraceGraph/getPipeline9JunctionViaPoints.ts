import type { HighDensityRoute } from "lib/types/high-density-types"

type Point = { x: number; y: number }

/** Coordinates closer than this (mm) are one via. */
const SAME_VIA_EPSILON = 1e-6

/**
 * Points where two or more routes change layer together. Repair that moves
 * one route at a time cannot move such a via: every route through it would
 * have to move with it.
 */
export function getPipeline9JunctionViaPoints(
  routes: HighDensityRoute[],
): Point[] {
  const viaStarts = routes
    .flatMap((route) =>
      route.route.flatMap((start, pointIndex) => {
        const end = route.route[pointIndex + 1]
        if (!end || start.z === end.z) return []
        return [{ route, x: start.x, y: start.y }]
      }),
    )
    .sort((left, right) => left.x - right.x || left.y - right.y)
  const junctionPoints: Point[] = []
  let groupStart = 0
  for (let index = 1; index <= viaStarts.length; index++) {
    const first = viaStarts[groupStart]!
    const current = viaStarts[index]
    if (
      current &&
      Math.abs(current.x - first.x) < SAME_VIA_EPSILON &&
      Math.abs(current.y - first.y) < SAME_VIA_EPSILON
    ) {
      continue
    }
    const group = viaStarts.slice(groupStart, index)
    if (new Set(group.map((via) => via.route)).size >= 2) {
      junctionPoints.push({ x: first.x, y: first.y })
    }
    groupStart = index
  }
  return junctionPoints
}
