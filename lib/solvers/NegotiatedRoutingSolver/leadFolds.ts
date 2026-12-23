import { canMove } from "./refine"
import type { RoutingGrid } from "./RoutingGrid"
import type { Net } from "./types"

type Run = [direction: number, steps: number]
interface Frame {
  along: number
  up: number
  x: number
  y: number
  width: number
  minRun: number
  maxRun: number
}

const diagonalSaving = 2 - Math.SQRT2

// Wrap the end of a lead when there is room beyond the via.
// A diagonal replaces two orthogonal steps, saving 2 - sqrt(2) cells.
function* endFolds({
  along,
  up,
  x,
  y,
  width,
  minRun,
  maxRun,
}: Frame): Generator<Run[]> {
  for (const corner of [Math.ceil(1.5 * width), 2 * width, width]) {
    const minimum = Math.max(2 * corner + width, 4 * width, y)
    for (let spacing = minimum; spacing <= 6 * width; spacing++) {
      const shift = spacing - y
      const saving = (2 * corner + shift) * diagonalSaving
      // Reserve the lateral shift as extra tuning margin when space allows.
      const reach = Math.min(
        Math.ceil((minRun - x - spacing + saving) / 2),
        Math.floor((maxRun - x - spacing - shift + saving) / 2),
      )
      if (reach < corner + width + 1 || x - shift < 4 * width + 1) continue
      if (x + spacing + shift + 2 * reach - saving < minRun) continue
      yield [
        [along, x - shift - width],
        [along - up, shift],
        [along, reach - corner + width],
        [along + up, corner],
        [up, spacing - 2 * corner],
        [up - along, corner],
        [-along, reach - corner],
      ]
    }
  }
}

// A transverse fold ends at the via instead of turning back along the pin row.
function* sideFolds({
  along,
  up,
  x,
  y,
  width,
  minRun,
  maxRun,
}: Frame): Generator<Run[]> {
  for (const corner of [2 * width, Math.ceil(1.5 * width), width]) {
    const saving = 3 * diagonalSaving * corner
    const minHeight = Math.max(
      2 * corner + width,
      y + corner,
      Math.ceil((minRun - x + y + saving) / 2),
    )
    const maxHeight = Math.floor((maxRun - x + y + saving) / 2)
    for (let first = x - 3 * corner - width; first >= 0; first--) {
      const bridge = x - first - 3 * corner
      if (bridge + 2 * corner < 4 * width) continue
      for (let height = minHeight; height <= maxHeight; height++) {
        yield [
          [along, first],
          [along + up, corner],
          [up, height - 2 * corner],
          [along + up, corner],
          [along, bridge],
          [along - up, corner],
          [-up, height - corner - y],
        ]
      }
    }
  }
}

function walk({
  grid,
  net,
  start,
  runs,
}: {
  grid: RoutingGrid
  net: Net
  start: number
  runs: Run[]
}): number[] | undefined {
  const path = [start]
  let cell = start
  for (const [d, length] of runs) {
    if (length < 0) return
    for (let j = 0; j < length; j++) {
      if (Math.floor((cell + d) / grid.area) !== Math.floor(start / grid.area))
        return
      if (!canMove(grid, { net, a: cell, d })) return
      cell += d
      if (grid.tracks[cell * grid.widths.length + net.profile]) return
      path.push(cell)
    }
  }
  return path
}

export function* leadFolds({
  grid,
  net,
  extraMm,
  rangeMm,
}: {
  grid: RoutingGrid
  net: Net
  extraMm: number
  rangeMm: number
}): Generator<Net> {
  const { area, columns, pitch } = grid
  const [branch, trunk] = net.routes
  const { path } = branch
  const stop = path.findIndex((cell, i) => Math.abs(cell - path[i - 1]) >= area)
  if (stop < 2) return
  const start = path[0]
  const end = path[stop - 1]
  const dx = (end % columns) - (start % columns)
  const dy = (end - start - dx) / columns
  let minRun = extraMm / pitch
  for (let i = 1; i < stop; i++) {
    const step = Math.abs(path[i] - path[i - 1])
    minRun += step === columns || step === 1 ? 1 : Math.SQRT2
  }
  const maxRun = minRun + rangeMm / pitch
  const width = Math.max(1, Math.round(net.width / pitch))
  const shapes = foldShapes({ dx, dy, columns, width, minRun, maxRun })
  for (const runs of shapes) {
    const lead = walk({ grid, net, start, runs })
    if (!lead || lead.at(-1) !== end) continue
    const route = { ...branch, path: [...lead, ...path.slice(stop)] }
    yield { ...net, routes: [route, trunk] }
  }
}

function* foldShapes({
  dx,
  dy,
  columns,
  width,
  minRun,
  maxRun,
}: {
  dx: number
  dy: number
  columns: number
  width: number
  minRun: number
  maxRun: number
}): Generator<Run[]> {
  for (const [run, rise, u, v] of [
    [dx, dy, 1, columns],
    [dy, dx, columns, 1],
  ]) {
    const x = Math.abs(run)
    if (x < 3 * width) continue
    for (const side of [-1, 1]) {
      const frame: Frame = {
        along: Math.sign(run) * u,
        up: side * v,
        x,
        y: side * rise,
        width,
        minRun,
        maxRun,
      }
      yield* endFolds(frame)
      yield* sideFolds(frame)
    }
  }
}
