import { routeTree } from "./routeTree"
import type { GridSearch } from "./GridSearch"
import type { RoutingGrid } from "./RoutingGrid"
import type { LengthGroup, Net } from "./types"

export type TimingWindow = {
  minimum?: number
  maximum?: number
  skew: number
  shortest: number
  longest: number
  nets: Net[]
  fixedCarriers?: LengthGroup["fixedCarriers"]
}

type RouteCost = {
  length: number
  vertical: number
  vias: number
  bends: number
}

export function measure(net: Net, grid: RoutingGrid): RouteCost {
  let length = 0
  let vertical = 0
  let vias = 0
  let bends = 0
  for (const { path, planeDrop } of net.routes) {
    let heading = 0
    if (planeDrop) vias++
    for (let i = 1; i < path.length; i++) {
      const d = path[i] - path[i - 1]
      if (Math.abs(d) >= grid.area) {
        vias++
        const span = grid.viaTravel(path[i - 1], path[i])
        vertical += span
        length += span
        heading = 0
        continue
      }
      if (heading && heading !== d) bends++
      heading = d
      const axial = Math.abs(d) === 1 || Math.abs(d) === grid.columns
      length += grid.pitch * (axial ? 1 : Math.SQRT2)
    }
  }
  return { length, vertical, vias, bends }
}

export function canMove(
  grid: RoutingGrid,
  { net, a, d }: { net: Net; a: number; d: number },
): boolean {
  const n = grid.widths.length
  const dest = a + d
  const owner = grid.pad[dest * n + net.profile]
  if (owner && owner !== net.id) return false
  if (Math.abs(d) === 1 || Math.abs(d) === grid.columns) return true
  const side = d === 1 + grid.columns || d === 1 - grid.columns ? 1 : -1
  const before = grid.pad[(a + side) * n + net.profile]
  const after = grid.pad[(dest - side) * n + net.profile]
  return (!before || before === net.id) && (!after || after === net.id)
}

// Replace right-angle corners only between unanchored cells. Tree endpoints,
// terminals and barrels stay fixed even on overlapping same-net branches.
export function bevel(net: Net, search: GridSearch): void {
  const { grid, tree } = search
  const { area, columns } = grid
  const mark = ++search.mark
  for (const pin of net.pins) search.markContact(pin)
  for (const { path } of net.routes) {
    tree[path[0]] = mark
    tree[path[path.length - 1]] = mark
    for (let j = 1; j < path.length; j++) {
      if (Math.abs(path[j] - path[j - 1]) >= area) search.markBarrel(path[j])
    }
  }
  for (const { path } of net.routes) {
    let count = 1
    for (let i = 1; i + 1 < path.length; i++) {
      const a = path[count - 1]
      const b = path[i]
      const c = path[i + 1]
      if (
        tree[b] === mark ||
        Math.abs(a - b) >= area ||
        Math.abs(c - b) >= area
      ) {
        path[count++] = b
        continue
      }
      const dx = (b % columns) - (a % columns)
      const dy = Math.floor(b / columns) - Math.floor(a / columns)
      const ex = (c % columns) - (b % columns)
      const ey = Math.floor(c / columns) - Math.floor(b / columns)
      const d = dx && dy ? (c - a) / 2 : c - a
      if (dx * ex + dy * ey !== 0) {
        path[count++] = b
        continue
      }
      const profiles = grid.widths.length
      const clearChord =
        a + d === c &&
        grid.diagonalClear[a * profiles + net.profile] &&
        grid.diagonalClear[c * profiles + net.profile]
      if (
        (!clearChord && !canMove(grid, { net, a, d })) ||
        grid.tracks[(a + d) * grid.widths.length + net.profile]
      ) {
        path[count++] = b
        continue
      }
      if (a + d !== c) path[count++] = a + d
    }
    if (path.length > 1) path[count++] = path[path.length - 1]
    path.length = count
  }
}

function missesPour(net: Net, grid: RoutingGrid): boolean {
  return net.routes.some(
    (r) => r.planeDrop && grid.noPlane[r.path[r.path.length - 1] % grid.area],
  )
}

function improveTree(
  {
    net,
    minimum,
    targetMode,
  }: { net: Net; minimum: number; targetMode: "pins" | "copper" },
  search: GridSearch,
): void {
  const { grid } = search
  grid.stamp(net, -1)
  const mandatory = missesPour(net, grid)
  const original = net.routes
  const before = measure(net, grid)
  routeTree(net, search, targetMode)
  if (mandatory && net.misses) throw Error("No usable plane contact")
  if (targetMode === "copper") bevel(net, search)
  const after = measure(net, grid)
  const regression =
    net.misses > 0 ||
    after.length + 1e-6 < minimum ||
    after.vias > before.vias ||
    after.bends > before.bends ||
    after.length > before.length + 1e-6
  if (!mandatory && regression) {
    net.routes = original
    net.misses = 0
  }
  grid.stamp(net, 1)
}

// Keep tuning space available until the timed conductors are settled.
// Only unanchored multi-terminal trees can benefit from a closer tap.
export function* shortenTrees(search: GridSearch): Generator<void> {
  for (const net of search.grid.nets.values()) {
    if (net.plane || net.pins.length < 3 || net.pins.some((pin) => pin.joined))
      continue
    improveTree({ net, minimum: 0, targetMode: "copper" }, search)
    yield
  }
}

export function* refine(
  search: GridSearch,
  windows: TimingWindow[],
): Generator<void> {
  const { grid } = search
  search.history.fill(0)
  search.price = 0
  search.strict = true
  const minimum = new Map<Net, number>()
  for (const { nets } of windows) {
    const shortest = Math.min(...nets.map((n) => measure(n, grid).length))
    for (const n of nets)
      minimum.set(n, Math.max(shortest, minimum.get(n) ?? 0))
  }
  for (const net of grid.nets.values()) {
    if (!net.routes.length || net.pins.some((p) => p.joined)) continue
    improveTree(
      { net, minimum: minimum.get(net) ?? 0, targetMode: "pins" },
      search,
    )
    yield
  }
  for (const net of grid.nets.values()) {
    if (missesPour(net, grid)) throw Error("Drop inside pour exclusion")
    grid.stamp(net, -1)
    bevel(net, search)
    grid.stamp(net, 1)
  }
}
