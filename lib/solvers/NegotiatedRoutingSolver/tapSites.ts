import type { GridSearch } from "./GridSearch"
import { bevel } from "./refine"
import type { RoutingGrid } from "./RoutingGrid"
import type { Branch, Net } from "./types"

function transition(path: number[], area: number): number {
  const index = path.findIndex(
    (cell, i) => Math.abs(cell - path[i - 1]) >= area,
  )
  if (index < 0) return -1
  for (let i = index + 1; i < path.length; i++)
    if (Math.abs(path[i] - path[i - 1]) >= area) return -1
  return index
}

// The tap shares its barrel with the incoming trunk. Moving the barrel
// must keep all three legs connected and leave the far launch untouched.
export function tappedBranch({
  net,
  area,
}: {
  net: Net
  area: number
}): { lead: Branch; trunk: Branch; launch: number } | undefined {
  if (
    net.rootPortId === undefined ||
    net.pins.some((pin) => pin.joined) ||
    net.timed ||
    net.pins.length !== 3 ||
    net.routes.length !== 2
  )
    return
  const [lead, trunk] = net.routes
  const root = net.pins.find((pin) => pin.id === net.rootPortId)
  if (!root || root.cell !== lead.path.at(-1)) return
  if (lead.planeDrop || trunk.planeDrop) return
  const tap = transition(lead.path, area)
  const launch = transition(trunk.path, area)
  if (
    tap < 0 ||
    launch < 0 ||
    lead.path[tap] % area !== trunk.path.at(-1)! % area
  )
    return
  return { lead, trunk, launch }
}

function connect({
  search,
  net,
  start,
  end,
}: {
  search: GridSearch
  net: Net
  start: number
  end: number
}): number[] | undefined {
  if (start === end) return [start]
  const pins = [start, end].map((cell) => ({
    ...net.pins[0],
    cell,
    plated: false,
  }))
  search.tree[end] = ++search.mark
  return search.find(
    { ...net, pins, maxBranchVias: 0 },
    { pin: 0, target: end },
  )?.path
}

// Keep the source drill clear while moving the tap on the other end.
function reserveLaunch({
  grid,
  xy,
  delta,
}: {
  grid: RoutingGrid
  xy: number
  delta: 1 | -1
}): void {
  const profile = grid.widths.length
  grid.padDrills.stampDrills({ xy, profile, counts: grid.noDrill, delta })
  for (const d of grid.offsets[profile][profile]) grid.noDrill[xy + d] += delta
}

// Visit each cell in a square shell once, clipped to the requested disk.
function* ringOffsets(ring: number): Generator<[number, number]> {
  if (ring === 0) {
    yield [0, 0]
    return
  }
  for (let dx = -ring; dx <= ring; dx++) {
    const step = Math.abs(dx) === ring ? 1 : 2 * ring
    for (let dy = -ring; dy <= ring; dy += step) yield [dx, dy]
  }
}

function* nearbySites({
  search,
  net,
  center,
  radius,
}: {
  search: GridSearch
  net: Net
  center: number
  radius: number
}): Generator<number> {
  const { grid } = search
  const x = center % grid.columns
  // Each legal site can cost three path searches. Scan outward lazily.
  let remaining = 1024
  for (let ring = 0; ring <= radius; ring++) {
    for (const [dx, dy] of ringOffsets(ring)) {
      if (x + dx < 0 || x + dx >= grid.columns) continue
      if (dx * dx + dy * dy > radius * radius) continue
      const site = center + dx + grid.columns * dy
      if (site < 0 || site >= grid.area || grid.drills[site]) continue
      if (!grid.canDrill(site, net.id)) continue
      yield site
      if (--remaining === 0) return
    }
  }
}

export function* tapSites({
  search,
  net,
  radiusMm,
}: {
  search: GridSearch
  net: Net
  radiusMm: number
}): Generator<Net> {
  const { grid } = search
  const { area, pitch } = grid
  const tree = tappedBranch({ net, area })
  if (!tree) return
  const { lead, trunk, launch } = tree
  const pin = lead.path[0]
  const end = lead.path.at(-1)!
  const start = trunk.path[launch]
  const center = end % area
  const extent = Math.max(grid.columns, area / grid.columns)
  const radius = Math.min(Math.floor(radiusMm / pitch + 1e-9), extent)
  if (radius < 1) return
  const xy = start % area
  reserveLaunch({ grid, xy, delta: 1 })
  try {
    for (const site of nearbySites({ search, net, center, radius })) {
      const stub = connect({ search, net, start: site + end - center, end })
      if (!stub || stub.length > radius + 1) continue
      const escape = connect({
        search,
        net,
        start: pin,
        end: site + pin - (pin % area),
      })
      if (!escape || escape.length > 2 * radius) continue
      const link = connect({
        search,
        net,
        start,
        end: site + start - (start % area),
      })
      if (!link) continue
      const routes = [
        { ...lead, path: [...escape, ...stub] },
        { ...trunk, path: [...trunk.path.slice(0, launch), ...link] },
      ]
      const trial = { ...net, routes }
      bevel(trial, search)
      yield trial
    }
  } finally {
    reserveLaunch({ grid, xy, delta: -1 })
  }
}
