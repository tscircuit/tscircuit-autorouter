import type { GridSearch } from "./GridSearch"
import { canMove } from "./refine"
import type { Net } from "./types"

type StepDirection = number

interface Run {
  first: number
  last: number
  direction: StepDirection
}

function runsOf(path: number[]): Run[] {
  const runs: Run[] = []
  for (let first = 0; first + 1 < path.length; ) {
    let last = first + 1
    const direction = path[last] - path[first]
    while (
      last + 1 < path.length &&
      path[last + 1] - path[last] === direction
    ) {
      last++
    }
    runs.push({ first, last, direction })
    first = last
  }
  return runs
}

interface Carrier {
  search: GridSearch
  net: Net
  exposure: (cell: number) => number
}

interface Slide extends Carrier {
  start: Run
  end: Run
}

// A rigid translation can cross a stationary return leg if the trace
// folds backwards. Restrict the window to steps across or along the runs.
function advances({ search, net, start, end }: Slide): boolean {
  const { grid } = search
  const { path } = net.routes[0]
  const heading = grid.directions.indexOf(start.direction)
  for (let i = start.last; i < end.first; i++) {
    const step = grid.directions.indexOf(path[i + 1] - path[i])
    const turn = Math.abs(step - heading)
    if (turn > 2 && turn < 6) return false
  }
  return true
}

function protectStationaryCopper({ search, net, start, end }: Slide): number {
  const { grid, tree } = search
  const { path } = net.routes[0]
  const { area, stencils, widths } = grid
  const trackStencil = stencils[net.profile][net.profile]
  const viaStencil = stencils[widths.length][net.profile]
  const layer = path[start.first] - (path[start.first] % area)
  const mark = ++search.mark
  for (let i = 0; i < path.length; i++) {
    const cell = path[i]
    if (i < start.first || i > end.last) {
      grid.forEachInBounds(cell, trackStencil, (target) => {
        tree[target] = mark
      })
    }
    if (i && Math.abs(cell - path[i - 1]) >= area) {
      const via = layer + (cell % area)
      grid.forEachInBounds(via, viaStencil, (target) => {
        tree[target] = mark
      })
    }
  }
  return mark
}

function chooseShift(slide: Slide): number {
  const { search, net, start, end, exposure } = slide
  const { grid, tree } = search
  const { path } = net.routes[0]
  const d = start.direction
  const first = start.first
  const last = end.last
  const left = start.last - first
  const right = last - end.first
  if (Math.max(left, right) <= 2 || !advances(slide)) return 0

  let shift = 0
  let best = 0
  for (let i = first + 1; i < last; i++) best += exposure(path[i])
  if (!best) return 0

  const mark = protectStationaryCopper(slide)
  const profiles = grid.widths.length
  // Leave at least two straight steps at each end of the window.
  for (let n = 2 - left; n <= right - 2; n++) {
    if (!n) continue
    const delta = n * d
    let score = 0
    let a = path[first]
    for (let i = first + 1; i < last; i++) {
      let b: number
      if (i <= start.last + n) b = path[first] + (i - first) * d
      else if (i >= end.first + n) b = path[last] - (last - i) * d
      else b = path[i - n] + delta
      const slot = b * profiles + net.profile
      const occupied = tree[b] === mark || grid.tracks[slot] || grid.pad[slot]
      if ((b !== path[i] && occupied) || !canMove(grid, { net, a, d: b - a })) {
        score = Infinity
        break
      }
      score += exposure(b)
      if (score >= best) break
      a = b
    }
    if (score >= best) continue
    best = score
    shift = n
  }
  return shift
}

// Exchange straight steps between two runs of the same heading. All
// intermediate steps move together, preserving turns, lengths and vias.
export function slideCarrierBends({ net, search, exposure }: Carrier): void {
  const { grid } = search
  const { path } = net.routes[0]
  const runs = runsOf(path)
  const previous = new Map<StepDirection, number>()
  for (const [index, end] of runs.entries()) {
    const d = end.direction
    if (Math.abs(d) >= grid.area) {
      previous.clear()
      continue
    }
    const from = previous.get(d)
    previous.set(d, index)
    if (from === undefined) continue
    const start = runs[from]
    if (start.first === 0 || end.last === path.length - 1) continue
    const shift = chooseShift({ net, search, start, end, exposure })
    if (!shift) continue
    start.last += shift
    end.first += shift
    for (let i = from + 1; i < index; i++) {
      runs[i].first += shift
      runs[i].last += shift
    }
    for (let i = from; i <= index; i++) {
      const run = runs[i]
      for (let k = run.first + 1; k <= run.last; k++) {
        path[k] = path[k - 1] + run.direction
      }
    }
  }
}
