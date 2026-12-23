import type { GridSearch } from "./GridSearch"
import type { RoutingGrid } from "./RoutingGrid"
import { bevel, measure, type TimingWindow } from "./refine"
import { routeTree } from "./routeTree"
import { slideCarrierBends } from "./slideCarrierBends"
import type { Net } from "./types"

interface Goal {
  net: Net
  longest: number
  minimum: number
  maximum: number
  lower: number
  upper: number
  length: number
}

interface Run {
  first: number
  last: number
  forward: number
  outward: number
  inward: number
  rise: number
  diagonal: boolean
  unit: number
}

interface Bank {
  corner: number
  flat: number
  spacing: number
  count: number
  depth: number
}

type Change = { score: number; path?: number[] }

interface Probe {
  dx: number
  dy: number
  offset: number
}

function getProbes({
  grid,
  net,
  radius,
}: {
  grid: RoutingGrid
  net: Net
  radius: number
}): Probe[] {
  return grid.directions.map((direction, i) => {
    const step = i % 2 === 0 ? grid.pitch : grid.pitch * Math.SQRT2
    const cells = direction * Math.round(radius / step)
    const dy = Math.round(cells / grid.columns)
    const dx = cells - dy * grid.columns
    return { dx, dy, offset: cells * grid.widths.length + net.profile }
  })
}

function crowding(
  cell: number,
  { grid, probes }: Pick<Budget, "grid" | "probes">,
): number {
  const x = cell % grid.columns
  const y = Math.floor((cell % grid.area) / grid.columns)
  const center = cell * grid.widths.length
  let occupied = 0
  for (const { dx, dy, offset } of probes) {
    if (x + dx < 0 || x + dx >= grid.columns) continue
    if (y + dy < 0 || (y + dy) * grid.columns >= grid.area) continue
    if (grid.tracks[center + offset]) occupied++
  }
  return occupied
}

function placeBank(
  { run, bank }: { run: Run; bank: Bank },
  budget: Budget,
): number[] | undefined {
  const { path, clear } = budget
  const { corner, flat, spacing, count, depth } = bank
  const span = count * (4 * corner + flat) + (count - 1) * spacing
  const first = run.first + 2
  const last = run.last - span - 2
  const middle = Math.floor((first + last) / 2)
  const shoulder = run.diagonal ? 2 * corner : corner
  const steps = [
    [run.outward, shoulder],
    [run.rise, depth],
    [run.outward, shoulder],
    [run.forward, flat],
    [run.inward, shoulder],
    [-run.rise, depth],
    [run.inward, shoulder],
    [run.forward, spacing],
  ]
  const detour: number[] = []
  let bestStart = -1
  let bestDetour: number[] = []
  let bestExposure = Infinity
  positions: for (let i = 0; i <= last - first; i++) {
    const start = middle + (i % 2 ? (i + 1) / 2 : -i / 2)
    let cell = path[start]
    detour.length = 0
    for (let j = 0; j < count * steps.length - 1; j++) {
      const [delta, size] = steps[j % steps.length]
      for (let k = 0; k < size; k++) {
        cell += delta
        if (!clear(cell)) continue positions
        detour.push(cell)
      }
    }
    if (cell !== path[start + span])
      throw Error("Tuning changed a carrier endpoint")
    // Compare only the changed portion. A detour can also move a
    // previously crowded straight run away from its neighbours.
    let exposure = 0
    for (const cell of detour) exposure += crowding(cell, budget)
    for (let k = start + 1; k <= start + span; k++)
      exposure -= crowding(path[k], budget)
    if (exposure >= bestExposure) continue
    bestExposure = exposure
    bestStart = start
    bestDetour = detour.slice()
  }
  if (bestStart < 0) return
  return [
    ...path.slice(0, bestStart + 1),
    ...bestDetour,
    ...path.slice(bestStart + span + 1),
  ]
}

interface Budget {
  deficit: number
  room: number
  pitch: number
  width: number
  path: number[]
  clear: (cell: number) => boolean
  grid: RoutingGrid
  probes: Probe[]
  best: Change
}

function fit({ bank, run }: { bank: Bank; run: Run }, budget: Budget): void {
  const { corner, count, flat } = bank
  const { deficit, room, pitch, best } = budget
  const extra = 4 * run.unit * corner * (Math.SQRT2 - 1)
  const gain = 2 * run.unit
  const desired = Math.ceil((deficit / count - extra) / gain)
  const allowed = Math.floor((room / count - extra) / gain)
  // A full lobe has eight 45-degree bends. Without a straight rise
  // the two consecutive shoulders are collinear, leaving four bends.
  // Price the actual turns in routing pitches to keep the score in mm.
  const separation = pitch * run.unit
  for (let depth = Math.min(desired, allowed); depth >= 0; depth--) {
    const added = count * (extra + gain * depth)
    const height = (2 * corner + depth) * run.unit
    const bends = depth > 0 ? 8 : 4
    const turns = separation * count * bends
    const footprint = height + 2 * run.unit * Math.abs(flat - pitch)
    const score = Math.abs(added - deficit) + (turns + footprint) / 8
    // Rounding up may overshoot. Below the target, prefer the first
    // feasible depth to keep as much of the needed length as possible.
    if (score >= best.score) {
      if (added <= deficit) break
      continue
    }
    bank.depth = depth
    const path = placeBank({ run, bank }, budget)
    if (!path) continue
    best.score = score
    best.path = path
    if (added <= deficit) break
  }
}

function searchBanks(run: Run, budget: Budget): void {
  // A terminal run ends at the exact pad center, which may lie slightly
  // off grid. Leave enough straight copper between turns that correcting
  // the final angle cannot bridge the two legs of the bend.
  const atPad = run.first === 0 || run.last === budget.path.length - 1
  for (const corner of [2, 3, 1, 4]) {
    const shoulder = Math.SQRT2 * corner * run.unit
    if (atPad && shoulder <= budget.width) continue
    const spacing = Math.max(2, budget.pitch - 2 * corner)
    for (let flat = spacing; flat <= spacing + 8; flat += 2) {
      const capacity =
        (run.last - run.first - 4 + spacing) / (4 * corner + flat + spacing)
      for (let count = 1; count <= Math.min(12, capacity); count++) {
        fit({ run, bank: { corner, flat, spacing, count, depth: 0 } }, budget)
      }
    }
  }
}

function extend(
  {
    net,
    deficit,
    room,
    blocked,
  }: {
    net: Net
    deficit: number
    room: number
    blocked: Uint8Array
  },
  search: GridSearch,
): boolean {
  const { grid } = search
  const { directions, pitch, board, offsets } = grid
  const path = net.routes[0].path
  const separation = board.clearance + net.width
  const clearance = Math.ceil(separation / pitch)
  const best: Change = { score: Infinity }
  const vias = grid.occupied(net.routes[0]).filter((q) => q >= grid.cells)
  const viaClearance = offsets[grid.widths.length][net.profile]
  // Probe one track pitch beyond the hard clearance mask. The mask
  // itself still decides legality for every width and every segment.
  const probes = getProbes({ grid, net, radius: separation })
  const clear = (cell: number): boolean => {
    const index = cell * grid.widths.length + net.profile
    return (
      cell >= 0 &&
      cell < grid.cells &&
      !blocked[cell] &&
      !grid.pad[index] &&
      !grid.tracks[index]
    )
  }
  for (let first = 0, last = 0; first + 1 < path.length; first = last) {
    const d = path[first + 1] - path[first]
    last = first + 1
    while (last + 1 < path.length && path[last + 1] - path[last] === d) last++
    if (last - first < clearance * 2) continue
    const h = directions.indexOf(d)
    if (h === -1) continue
    const diagonal = h % 2 === 1
    const unit = diagonal ? pitch * Math.SQRT2 : pitch
    // Protect the remote sections of the same conductor as well as all
    // other conductors. A meander may not short across an earlier turn.
    blocked.fill(0)
    for (let i = 0; i < path.length; i++) {
      if (i >= first - clearance && i <= last + clearance) continue
      for (const off of offsets[net.profile][net.profile])
        blocked[path[i] + off] = 1
    }
    // A bend touching its own via or pad bypasses part of the tuned path.
    // Through barrels occupy every layer, including the current run.
    const layer = path[first] - (path[first] % grid.area)
    for (const via of vias) {
      const center = layer + (via % grid.area)
      for (const off of viaClearance) blocked[center + off] = 1
    }
    for (const side of [1, -1]) {
      searchBanks(
        {
          first,
          last,
          forward: d,
          diagonal,
          unit,
          rise: directions[(h + 2 * side + 8) % 8],
          outward: directions[(h + side + 8) % 8],
          inward: directions[(h - side + 8) % 8],
        },
        {
          deficit,
          room,
          path,
          clear,
          grid,
          probes,
          best,
          pitch: Math.ceil(separation / unit),
          width: net.width,
        },
      )
    }
  }
  if (!best.path) return false
  net.routes[0].path = best.path
  return true
}

function tune(
  { net, goal, blocked }: { net: Net; goal: Goal; blocked: Uint8Array },
  search: GridSearch,
): number {
  let { length } = measure(net, search.grid)
  for (let i = 0; i < 5 && length < goal.lower; i++) {
    const deficit = goal.lower - length
    const room = goal.upper - length
    if (!extend({ net, deficit, room, blocked }, search)) break
    length = measure(net, search.grid).length
  }
  return length
}

type Detour = "direct" | "via" | "track"

// A shortest path can leave no tuning room. Discourage reuse of the
// current drill sites or trace corridor for one strict search at a time.
// Refinement starts with empty congestion history.
function priceDetour(
  { net, detour, cost }: { net: Net; detour: Detour; cost: number },
  { grid, history }: GridSearch,
): void {
  if (detour === "direct") return
  const via = detour === "via"
  const profile = via ? grid.widths.length : net.profile
  const offsets = grid.offsets[profile][profile]
  for (const cell of grid.occupied(net.routes[0])) {
    const isDrill = cell >= grid.cells
    if (isDrill !== via) continue
    const layer = Math.floor(cell / grid.area)
    for (const d of offsets) {
      const q = cell + d
      if (Math.floor(q / grid.area) !== layer) continue
      if (
        Math.abs((cell % grid.columns) - (q % grid.columns)) >
        grid.columns / 2
      )
        continue
      history[q] = cost
    }
  }
}

function tuneCarrier(
  { goal, blocked }: { goal: Goal; blocked: Uint8Array },
  search: GridSearch,
): void {
  const { net } = goal
  const { grid } = search
  let best = tune({ net, goal, blocked }, search)
  const target = Math.min(goal.lower, goal.upper) - 2 * grid.pitch
  const layers = search.preferredLayers.get(net) ?? net.layerOffsets
  for (const detour of ["direct", "via", "track"] as const) {
    const cost = detour === "via" ? search.drillCost : 1
    for (const offset of layers) {
      if (best >= target) return
      const z = offset / grid.area
      if (grid.board.layers[z] === net.pins[0].layers[0]) continue
      const trial: Net = { ...net, carrierLayer: z }
      priceDetour({ net, detour, cost }, search)
      routeTree(trial, search)
      priceDetour({ net, detour, cost: 0 }, search)
      if (trial.misses) continue
      bevel(trial, search)
      if (measure(trial, grid).length > goal.upper) continue
      const next = tune({ net: trial, goal, blocked }, search)
      if (next <= best) continue
      net.routes = trial.routes
      best = next
    }
  }
}

interface LengthRange {
  shortest: number
  longest: number
  longestPlanar: number
  spanSpread: number
}

function range(group: TimingWindow, search: GridSearch): LengthRange {
  let longestPlanar = 0
  let minVertical = Infinity
  let maxVertical = 0
  let { shortest, longest } = group
  for (const net of group.nets) {
    const { length, vias, vertical } = measure(net, search.grid)
    minVertical = Math.min(minVertical, vertical)
    maxVertical = Math.max(maxVertical, vertical)
    longestPlanar = Math.max(longestPlanar, length - vertical)
    if (vias !== 2) throw Error("Unbalanced layer transitions")
    shortest = Math.min(shortest, length)
    longest = Math.max(longest, length)
  }
  return {
    shortest,
    longest,
    longestPlanar,
    spanSpread: maxVertical - minVertical,
  }
}

// Intersect every applicable skew window before allocating space, including
// references shared across groups. The final check uses the actual bound.
export function* matchLengths(
  search: GridSearch,
  windows: TimingWindow[],
): Generator<void> {
  const { grid } = search
  const goals = new Map<Net, Goal>()
  for (const group of windows) {
    const { longest: actual, longestPlanar, spanSpread } = range(group, search)
    // Give the grid room to round up when the entire group is shorter
    // than its requested length. A zero-width goal is rarely reachable.
    const margin = Math.min(group.skew / 2, 2 * grid.pitch)
    let floor = 0
    if (group.minimum !== undefined) {
      floor = Math.min(group.minimum + margin, group.maximum ?? Infinity)
    }
    const longest = Math.max(actual, floor)
    // With no fixed reference, aim for equal planar runs when the difference
    // in barrel travel fits the physical budget on its own.
    const alignPlanar =
      !Number.isFinite(group.shortest) && spanSpread <= group.skew
    for (const net of group.nets) {
      const { length, vertical } = measure(net, grid)
      const goal = goals.get(net) ?? {
        net,
        length,
        longest: 0,
        minimum: 0,
        maximum: Infinity,
        lower: 0,
        upper: Infinity,
      }
      let target = longest
      if (alignPlanar) target = Math.max(longestPlanar + vertical, floor)
      goal.longest = Math.max(goal.longest, longest)
      goal.minimum = Math.max(
        goal.minimum,
        group.minimum ?? 0,
        longest - group.skew,
      )
      goal.maximum = Math.min(
        goal.maximum,
        group.maximum ?? Infinity,
        Math.min(group.shortest, longest) + group.skew,
      )
      goal.lower = Math.max(goal.lower, goal.minimum, target - group.skew / 5)
      goal.upper = Math.min(goal.upper, Math.max(longest, target), goal.maximum)
      goals.set(net, goal)
    }
  }
  // A path can belong to two buses whose preferred lengths disagree.
  // Centre it between their targets, clipped to the hard intersection.
  for (const goal of goals.values()) {
    if (goal.lower <= goal.upper || goal.minimum > goal.maximum) continue
    const midpoint = (goal.upper + goal.longest) / 2
    goal.lower = Math.max(goal.minimum, Math.min(midpoint, goal.maximum))
    goal.upper = Math.min(goal.lower + grid.pitch, goal.maximum)
  }
  const blocked = new Uint8Array(grid.cells)
  const ordered = [...goals.values()].sort(
    (a, b) => b.lower - b.length - (a.lower - a.length),
  )
  for (const goal of ordered) {
    if (goal.lower <= goal.length) continue
    grid.stamp(goal.net, -1)
    tuneCarrier({ goal, blocked }, search)
    grid.stamp(goal.net, 1)
    yield
  }
  for (const group of windows) {
    const { shortest: low, longest: high } = range(group, search)
    if (
      low < (group.minimum ?? 0) - 1e-6 ||
      high > (group.maximum ?? Infinity) + 1e-6
    ) {
      throw Error(`Outside the bus length window ${low}..${high}`)
    }
    if (high - low > group.skew + 1e-6)
      throw Error(
        "Length range " + low + ".." + high + " exceeds " + group.skew,
      )
  }
}

// Finish all tree taps first. A spacing change must not displace a
// branch or change the via count on an unrelated net.
export function spreadMatchedTraces(search: GridSearch): void {
  const { grid } = search
  for (const net of grid.nets.values()) {
    if (!net.timed) continue
    const probes = [net.width, 2 * net.width].flatMap((radius) =>
      getProbes({ grid, net, radius }),
    )
    grid.stamp(net, -1)
    slideCarrierBends({
      net,
      search,
      exposure: (cell) => crowding(cell, { grid, probes }),
    })
    grid.stamp(net, 1)
  }
}
