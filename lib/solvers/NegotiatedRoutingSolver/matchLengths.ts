import type { GridSearch } from "./GridSearch"
import { bevel, measure, type TimingWindow } from "./refine"
import { routeTree } from "./routeTree"
import type { Net } from "./types"

interface Goal {
  net: Net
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

function placeBank(
  { run, bank }: { run: Run; bank: Bank },
  {
    path,
    clear,
  }: {
    path: number[]
    clear: (cell: number) => boolean
  },
): number[] | undefined {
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
    return [
      ...path.slice(0, start + 1),
      ...detour,
      ...path.slice(start + span + 1),
    ]
  }
}

interface Budget {
  deficit: number
  room: number
  pitch: number
  path: number[]
  clear: (cell: number) => boolean
  best: Change
}

function fit({ bank, run }: { bank: Bank; run: Run }, budget: Budget): void {
  const { corner, count, flat } = bank
  const { deficit, room, pitch, best } = budget
  const extra = 4 * run.unit * corner * (Math.SQRT2 - 1)
  const gain = 2 * run.unit
  const desired = Math.ceil((deficit / count - extra) / gain)
  const allowed = Math.floor((room / count - extra) / gain)
  for (let depth = Math.min(desired, allowed); depth >= 0; depth--) {
    const added = count * (extra + gain * depth)
    const height = (2 * corner + depth) * run.unit
    const missing = Math.max(0, deficit - added)
    const score =
      missing * 1000 +
      height * 2 +
      count * 0.32 +
      0.15 * Math.abs(corner - 2) +
      0.04 * Math.abs(flat - pitch) +
      0.8 * (added - deficit)
    if (score >= best.score) break
    bank.depth = depth
    const path = placeBank({ run, bank }, budget)
    if (!path) continue
    best.score = score
    best.path = path
    break
  }
}

function searchBanks(run: Run, budget: Budget): void {
  for (const corner of [2, 3, 1, 4]) {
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
  const clear = (cell: number): boolean => {
    const index = cell * grid.widths.length + net.profile
    const owner = grid.pad[index]
    return (
      cell >= 0 &&
      cell < grid.cells &&
      !blocked[cell] &&
      (!owner || owner === net.id) &&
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
          best,
          pitch: Math.ceil(separation / unit),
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

function tuneCarrier(
  { goal, blocked }: { goal: Goal; blocked: Uint8Array },
  search: GridSearch,
): void {
  const { net } = goal
  const { grid } = search
  let best = tune({ net, goal, blocked }, search)
  const target = Math.min(goal.lower, goal.upper) - 2 * grid.pitch
  for (const offset of net.layerOffsets) {
    if (best >= target) break
    const z = offset / grid.area
    if (grid.board.layers[z] === net.pins[0].layers[0]) continue
    const trial: Net = { ...net, carrierLayer: z }
    routeTree(trial, search)
    if (trial.misses) continue
    bevel(trial, search)
    if (measure(trial, grid).length > goal.upper) continue
    const next = tune({ net: trial, goal, blocked }, search)
    if (next <= best) continue
    net.routes = trial.routes
    best = next
  }
}

function range(group: TimingWindow, search: GridSearch): number[] {
  let { shortest, longest } = group
  for (const net of group.nets) {
    const { length, vias } = measure(net, search.grid)
    if (vias !== 2) throw Error("Unbalanced layer transitions")
    shortest = Math.min(shortest, length)
    longest = Math.max(longest, length)
  }
  return [shortest, longest]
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
    const [, longest] = range(group, search)
    for (const net of group.nets) {
      const goal = goals.get(net) ?? {
        net,
        lower: 0,
        upper: Infinity,
        length: measure(net, grid).length,
      }
      goal.lower = Math.max(goal.lower, longest - group.skew / 5)
      goal.upper = Math.min(goal.upper, longest, group.shortest + group.skew)
      goals.set(net, goal)
    }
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
    const [low, high] = range(group, search)
    if (high - low > group.skew + 1e-6)
      throw Error(
        "Length range " + low + ".." + high + " exceeds " + group.skew,
      )
  }
}
