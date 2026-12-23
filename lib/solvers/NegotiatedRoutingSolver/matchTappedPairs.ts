import { GridSearch } from "./GridSearch"
import { leadFolds } from "./leadFolds"
import { measure } from "./refine"
import type { RoutingGrid } from "./RoutingGrid"
import { tapSites, tappedBranch } from "./tapSites"
import type { Net, NetId } from "./types"

export interface TappedPair {
  members: [NetId, NetId]
  lengthTolerance: number
  tolerancePs: number
}

export interface TapMatchingOptions {
  grid: RoutingGrid
  pairs: TappedPair[]
  radiusMm: number
  psPerMm: Record<string, number>
  /** Measure the signal path between its endpoints, excluding the tap stub.
   * Use the propagation rate on the layer available for final tuning. */
  measurePath: (net: Net) => {
    lengthMm: number
    delayPs: number
    tuningPsPerMm: number
  }
}

interface ElectricalPath {
  length: number
  time: number
  rate: number
  bends: number
}

interface Member {
  net: Net
  path: ElectricalPath
}

interface Search {
  context: TapMatchingOptions
  search: GridSearch
  pair: TappedPair
}

interface Choice {
  first: Net
  second: Net
  score: number
}

// Bound the work per pair independently of board size.
const maxSiteOptions = 512
const maxFeasibleFolds = 16
const maxFoldTrials = 128

function evaluate(net: Net, context: TapMatchingOptions): ElectricalPath {
  const { lengthMm, delayPs, tuningPsPerMm } = context.measurePath(net)
  const values = [lengthMm, delayPs, tuningPsPerMm]
  if (values.some((value) => !Number.isFinite(value) || value <= 0))
    throw Error("Invalid timing measurement for " + net.key)
  const { bends } = measure(net, context.grid)
  return { length: lengthMm, time: delayPs, rate: tuningPsPerMm, bends }
}

function collides(net: Net, grid: RoutingGrid): boolean {
  for (const branch of net.routes) {
    for (const cell of grid.occupied(branch)) {
      if (cell >= grid.cells) {
        if (grid.drills[cell - grid.cells]) return true
      } else if (grid.tracks[cell * grid.widths.length + net.profile]) {
        return true
      }
    }
  }
  return false
}

function options(plan: Search, member: Member): Member[] {
  const { context, search } = plan
  const { radiusMm } = context
  const { net } = member
  const candidates = [member]
  context.grid.stamp(net, -1)
  try {
    for (const trial of tapSites({ search, net, radiusMm })) {
      candidates.push({ net: trial, path: evaluate(trial, context) })
      if (candidates.length >= maxSiteOptions) break
    }
  } finally {
    context.grid.stamp(net, 1)
  }
  return candidates
}

// Additional carrier length can correct delay or length separately. Both
// are feasible together only when the two permitted intervals intersect.
export function tuningWindow({
  first,
  second,
  pair,
}: {
  first: ElectricalPath
  second: ElectricalPath
  pair: Pick<TappedPair, "lengthTolerance" | "tolerancePs">
}): { extra: number; error: number } {
  const [fast, slow] = [first, second].sort((a, b) => a.time - b.time)
  const gap = slow.time - fast.time
  const length = slow.length - fast.length
  const tolerance = pair.lengthTolerance
  if (gap <= pair.tolerancePs)
    return { extra: 0, error: Math.abs(length) / tolerance }
  const extra = gap / fast.rate
  const error =
    Math.abs(extra - length) / (tolerance + pair.tolerancePs / fast.rate)
  return { extra, error }
}

function cost({
  first,
  second,
  pair,
}: {
  first: ElectricalPath
  second: ElectricalPath
  pair: TappedPair
}): number {
  const { extra, error } = tuningWindow({ first, second, pair })
  if (error > 1) return Infinity
  // Costs in mm. Prefer short runs, fewer corrections and timing margin.
  return (
    first.length +
    second.length +
    1.5 * extra +
    (first.bends + second.bends) * 0.08 +
    5 * error
  )
}

// Removing the part of the length explained by delay isolates the
// mismatch that a fold on the tuning layer cannot correct.
function residual(path: ElectricalPath): number {
  const equivalentLength = path.time / path.rate
  return path.length - equivalentLength
}

interface Trial {
  plan: Search
  first: Member
  second: Member
}

function* adjustments({ plan, first, second }: Trial): Generator<Net> {
  const { context, pair } = plan
  const { grid, radiusMm } = context
  const { net, path } = first
  const rate = second.path.rate
  const difference = residual(second.path) - residual(path)
  const allowance = pair.lengthTolerance + pair.tolerancePs / rate
  if (difference <= allowance) {
    yield net
    return
  }
  const leadLayer = Math.floor(net.routes[0].path[0] / grid.area)
  const layer = grid.board.layers[leadLayer]
  const leadRate = context.psPerMm[layer]
  if (!Number.isFinite(leadRate) || leadRate <= 0)
    throw Error("Missing propagation rate for " + layer)
  const fraction = 1 - leadRate / rate
  if (fraction <= 0) return
  // Give the off-grid pin exit a fraction of a cell of slack, then use
  // measured endpoints to decide whether the resulting path is legal.
  const extraMm = (difference - allowance) / fraction - grid.pitch / 5
  if (extraMm <= 0) {
    yield net
    return
  }
  if (extraMm > 2 * radiusMm) return
  yield* leadFolds({ grid, net, extraMm, rangeMm: (radiusMm * 2) / 3 })
}

function bestLead({ plan, first, second }: Trial): Choice | undefined {
  const { context, pair } = plan
  if (collides(first.net, context.grid)) return
  let best: Choice | undefined
  let accepted = 0
  let attempts = 0
  for (const net of adjustments({ plan, first, second })) {
    if (++attempts > maxFoldTrials) break
    const path = net === first.net ? first.path : evaluate(net, context)
    const score = cost({ first: path, second: second.path, pair })
    if (!Number.isFinite(score)) continue
    if (!best || score < best.score)
      best = { first: net, second: second.net, score }
    if (++accepted >= maxFeasibleFolds) break
  }
  return best
}

function findMatch({
  plan,
  leads,
  mates,
}: {
  plan: Search
  leads: Member[]
  mates: Member[]
}): Choice | undefined {
  const { grid } = plan.context
  let best: Choice | undefined
  for (const mate of mates) {
    grid.stamp(mate.net, 1)
    try {
      for (const lead of leads) {
        if (best && lead.path.length + mate.path.length >= best.score) continue
        const candidate = bestLead({ plan, first: lead, second: mate })
        if (candidate && (!best || candidate.score < best.score))
          best = candidate
      }
    } finally {
      grid.stamp(mate.net, -1)
    }
  }
  return best
}

function matchPair({ plan, first, second }: Trial): void {
  const { grid, radiusMm } = plan.context
  const leads = options(plan, first).filter(
    (m) => m.path.length <= first.path.length + radiusMm * 1.5,
  )
  const mates = options(plan, second).filter(
    (m) => m.path.length <= second.path.length + radiusMm,
  )
  grid.stamp(first.net, -1)
  grid.stamp(second.net, -1)
  try {
    const best = findMatch({ plan, leads, mates })
    if (!best) return
    first.net.routes = best.first.routes
    second.net.routes = best.second.routes
  } finally {
    grid.stamp(first.net, 1)
    grid.stamp(second.net, 1)
  }
}

function member(key: NetId, context: TapMatchingOptions): Member | undefined {
  const { grid } = context
  const net = grid.nets.get(key)
  if (!net) throw Error("Missing pair member " + key)
  if (!tappedBranch({ net, area: grid.area })) return
  return { net, path: evaluate(net, context) }
}

/** Reposition shared tap vias on a stamped grid before final length tuning.
 * Only replace both routes when the modeled length and delay windows overlap.
 * The caller must still tune and measure the emitted paths. */
export function matchTappedPairs(context: TapMatchingOptions): void {
  const { grid, radiusMm, pairs } = context
  if (!Number.isFinite(radiusMm) || radiusMm <= 0)
    throw Error("Expected a positive search radius")
  const search = new GridSearch(grid)
  search.strict = true
  for (const pair of pairs) {
    const [left, right] = pair.members
    const limits = [pair.lengthTolerance, pair.tolerancePs]
    if (left === right || limits.some((n) => !Number.isFinite(n) || n <= 0))
      throw Error("Expected two different signals and positive tolerances")
    const a = member(left, context)
    const b = member(right, context)
    if (!a || !b || a.path.rate !== b.path.rate) continue
    if (Number.isFinite(cost({ first: a.path, second: b.path, pair }))) continue
    const plan = { context, search, pair }
    if (residual(a.path) < residual(b.path))
      matchPair({ plan, first: a, second: b })
    else matchPair({ plan, first: b, second: a })
  }
}
