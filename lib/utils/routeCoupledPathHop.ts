import { segmentToSegmentMinDistance } from "@tscircuit/math-utils"
import type { HighDensityRoute } from "lib/types/high-density-types"
import type { DifferentialPair, SimpleRouteJson } from "lib/types/srj-types"
import { getSegmentToObstacleDistance } from "./getSegmentToObstacleDistance"

type Point = HighDensityRoute["route"][number]
const eps = 1e-6

/** Route two interleaved contact ties around opposite sides of their pad row.
 * In row coordinates x points downstream and y runs along the contact row.
 * The equal-depth excursions keep both contact-to-receiver lengths matched. */
export function routeCoupledPathHop(
  srj: SimpleRouteJson,
  pair: DifferentialPair,
  hops: HighDensityRoute[],
  routes: HighDensityRoute[],
): HighDensityRoute[] {
  const index = pair.coupledHopIndex!
  const label = `Differential pair hop ${index}`
  if (hops.length !== 4 || (index !== 0 && index !== 1))
    throw new Error(`${label}: expected two hops per lane and coupledHopIndex 0 or 1`)
  if (srj.traces?.length || srj.jumpers?.length)
    throw new Error(`${label}: preloaded copper is unsupported`)

  const lanes = pair.connectionNames.map((root, i) => {
    const run = hops[2 * i + index]!
    const tie = hops[2 * i + 1 - index]!
    const ends = [run.route[0]!, run.route.at(-1)!]
    const contacts = [tie.route[0]!, tie.route.at(-1)!]
    const start = ends.find((p) => contacts.some((q) =>
      p.z === q.z && Math.hypot(p.x - q.x, p.y - q.y) < eps,
    ))
    if (!start) throw new Error(`${label}: missing shared terminal on ${root}`)
    const end = ends.find((p) => p !== start)!
    const other = contacts.find((p) => Math.hypot(p.x - start.x, p.y - start.y) > eps)
    if (!other || start.z !== 0 || other.z !== 0 || end.z !== 0)
      throw new Error(`${label}: expected three distinct top-layer terminals`)
    return { root, run, tie, start, other, end }
  })
  const [a, b] = lanes
  const vertical = Math.abs(a.start.x - b.start.x) > Math.abs(a.start.y - b.start.y)
  const along = vertical ? "y" : "x"
  const across = vertical ? "x" : "y"
  const direction = Math.sign(a.end[along] - a.start[along])
  const mid = (a.start[across] + b.start[across]) / 2
  const span = direction * (a.end[along] - a.start[along])
  const margin = srj.minTraceToPadEdgeClearance ?? 0.15
  const gap = pair.traceGap ?? margin
  const pitch = gap + (a.run.traceThickness + b.run.traceThickness) / 2
  const radius = Math.max(...hops.map((r) => r.traceThickness)) / 2
  const pads = srj.obstacles.filter((o) => lanes.some(({ start, other, root }) =>
    o.connectedTo.includes(root) && [start, other].some((p) =>
      getSegmentToObstacleDistance({ start: p, end: p, obstacle: o }) < eps,
    ),
  ))
  const depth = Math.max(0, ...pads.map((o) => (vertical ? o.height : o.width) / 2)) +
    margin + 2 * radius
  const lead = depth + pitch
  const tail = Math.max(0, ...srj.obstacles.filter((o) =>
    lanes.some(({ end }) => getSegmentToObstacleDistance({
      start: end, end, obstacle: o,
    }) < eps),
  ).map((o) => (vertical ? o.height : o.width) / 2)) + margin + radius

  if (lanes.some(({ start, end }) =>
    (start[across] - mid) * (end[across] - mid) <= 0,
  )) throw new Error(
    `${label}: terminal order would cross the pair. Try reversing both connector contact orders together.`,
  )
  if (!(gap >= 0) || lanes.some(({ start, other, end }) =>
    Math.abs(start[along] - a.start[along]) > eps ||
    Math.abs(other[along] - a.start[along]) > eps ||
    Math.abs(end[along] - a.end[along]) > eps ||
    Math.min(Math.abs(start[across] - mid), Math.abs(end[across] - mid)) < pitch / 2
  )) throw new Error(`${label}: no aligned fanout for the requested gap`)

  const fixed = routes.filter((r) => !hops.includes(r))
  const clearance = radius + (srj.minBoardEdgeClearance ?? margin)
  const { minX, maxX, minY, maxY } = srj.bounds
  const replacements = new Map<HighDensityRoute, HighDensityRoute>()
  const lengths = lanes.map(({ run, tie, start, other, end, root }, i) => {
    const point = (x: number, y: number): Point => ({
      x: vertical ? y : start.x + direction * x,
      y: vertical ? start.y + direction * x : y,
      z: start.z,
    })
    const y = start[across]
    const target = mid + Math.sign(y - mid) * pitch / 2
    // Split the two copper envelopes inside the shared pad. A centerline
    // offset of a single radius still leaves a shortcut outside the pad.
    const offset = radius + margin / 4
    const outer = y + Math.sign(y - mid) * offset
    const enter = lead + Math.abs(y - target)
    const exit = span - tail - Math.abs(end[across] - target)
    const uncoupled = lead - 2 * offset + tail + Math.SQRT2 *
      (offset + Math.abs(outer - target) + Math.abs(end[across] - target))
    if (enter >= exit || uncoupled > (pair.maxUncoupledLength ?? Infinity) + eps)
      throw new Error(`${label}: insufficient coupled length after terminal fanout`)
    const side = i === 0 ? 1 : -1
    const bend = Math.sign(other[across] - y) * radius
    const local = other[across]
    if (Math.abs(local - y) < 4 * radius || (local - y) * (outer - y) >= 0)
      throw new Error(`${label}: insufficient room to separate contact ties`)
    const paths: [HighDensityRoute, Point[]][] = [
      [run, [start, point(offset, outer), point(lead - offset, outer), point(enter, target),
        point(exit, target), point(span - tail, end[across]), end]],
      [tie, [start, point(side * radius, y + bend),
        point(side * (depth - radius), y + bend), point(side * depth, y + 2 * bend),
        point(side * depth, local - 2 * bend), point(side * (depth - radius), local - bend),
        point(side * radius, local - bend), other]],
    ]
    return paths.map(([route, points]) => {
      const first = route.route[0]!
      if (Math.hypot(first.x - start.x, first.y - start.y) > eps) points.reverse()
      points[0] = route.route[0]!
      points[points.length - 1] = route.route.at(-1)!
      let length = 0
      for (const [j, q] of points.entries()) {
        if (!j) continue
        const p = points[j - 1]!
        length += Math.hypot(q.x - p.x, q.y - p.y)
        const blocked = srj.obstacles.some((o) =>
          !o.connectedTo.includes(root) &&
          getSegmentToObstacleDistance({ start: p, end: q, obstacle: o }) + eps <
            radius + (o.isNonPlatedHole ? srj.minTraceToHoleEdgeClearance ?? margin : margin),
        ) || fixed.some((r) => r.route.some((v, k) => k > 0 &&
          segmentToSegmentMinDistance(p, q, r.route[k - 1]!, v) + eps <
            route.traceThickness / 2 + r.traceThickness / 2 +
            (hops.some((h) => h.connectionName === r.connectionName) ? gap : margin),
        ) || r.vias.some((v) =>
          segmentToSegmentMinDistance(p, q, v, v) < radius + r.viaDiameter / 2 + margin,
        ))
        const nearEdge = [p, q].some(({ x, y }) =>
          x < minX + clearance || x > maxX - clearance ||
          y < minY + clearance || y > maxY - clearance,
        ) || srj.outline?.some((v, k, outline) =>
          segmentToSegmentMinDistance(p, q, v, outline[(k + 1) % outline.length]!) < clearance,
        )
        if (blocked || nearEdge)
          throw new Error(`${label}: coupled fanout blocked on ${root}`)
      }
      replacements.set(route, { ...route, route: points, vias: [], jumpers: [] })
      if (route === tie) fixed.push(replacements.get(run)!, replacements.get(tie)!)
      return length
    })
  })
  const [[p, pt], [n, nt]] = lengths
  if (Math.max(Math.abs(p - n), Math.abs(p + pt - n - nt)) > pair.lengthTolerance + eps)
    throw new Error(`${label}: contact-to-endpoint skew exceeds tolerance`)
  return routes.map((r) => replacements.get(r) ?? r)
}
