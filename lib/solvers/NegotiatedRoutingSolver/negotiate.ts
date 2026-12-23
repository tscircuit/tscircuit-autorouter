import { GridSearch } from "./GridSearch"
import { routeTree } from "./routeTree"
import type { Net } from "./types"

type Footprint = { cells: number[]; own: number[] }[]

// Several consecutive steps cover the same clearance disk. Save how many
// times this net covered its own centreline on insertion. Each round can
// then audit every net without removing and restamping unchanged copper.
function insert(net: Net, search: GridSearch): Footprint {
  const { grid } = search
  const profiles = grid.widths.length
  const load = (q: number): number =>
    q >= grid.cells
      ? grid.drills[q - grid.cells]
      : grid.tracks[q * profiles + net.profile]
  const footprint = net.routes.map((branch) => {
    const cells = grid.occupied(branch)
    return { cells, own: cells.map(load) }
  })
  grid.stamp(net, 1)
  for (const { cells, own } of footprint) {
    for (let i = 0; i < cells.length; i++) own[i] = load(cells[i]) - own[i]
  }
  return footprint
}

function scan(
  { net, footprint }: { net: Net; footprint: Footprint },
  search: GridSearch,
): number {
  const { grid, history } = search
  const { cells, drills, tracks, directions } = grid
  const profiles = grid.widths.length
  let collisions = 0
  net.conflicts = 0
  for (const { cells: path, own } of footprint) {
    let blocked = false
    for (let i = 0; i < path.length; i++) {
      const q = path[i]
      const drill = q >= cells
      const occupied = drill
        ? drills[q - cells]
        : tracks[q * profiles + net.profile]
      if (occupied === own[i]) continue
      blocked = true
      history[q] += drill ? 12 : 1.9
      for (const d of directions) history[q + d] += drill ? 2.5 : 0.48
      collisions++
    }
    if (blocked) net.conflicts++
  }
  return collisions
}

// Reset both directions of the conflict counts. A saved route set is
// complete, but its congestion history belongs to an earlier round.
function restoreContest({
  search,
  nets,
  routes,
  footprints,
}: {
  search: GridSearch
  nets: Net[]
  routes: Net["routes"][]
  footprints: Map<Net, Footprint>
}): void {
  search.history.fill(0)
  for (const [i, net] of nets.entries()) {
    search.grid.stamp(net, -1)
    net.routes = routes[i]
    net.misses = 0
    footprints.set(net, insert(net, search))
  }
  for (const net of nets) {
    scan({ net, footprint: footprints.get(net)! }, search)
  }
}

interface RoundReport {
  round: number
  missing: number
  conflicts: number
  cells: number
  expanded: number
}

export function* negotiate(
  search: GridSearch,
): Generator<RoundReport | undefined> {
  const { grid } = search
  const nets = Array.from(grid.nets.values())
  const initialOrder = [
    ...nets.filter((n) => n.timed).reverse(),
    ...nets.filter((n) => !n.timed),
  ]
  let order = initialOrder.slice()
  const footprints = new Map<Net, Footprint>()
  // Allow a single crossing to be negotiated for less than a layer change.
  // Otherwise blocking one exit can displace an entire chain of neighbours.
  const { wideDrillSpacing } = search
  const ceiling = wideDrillSpacing ? search.negotiatedDrillCost / 2 : 64
  let saturatedRounds = 0
  let lastContest: Net["routes"][] | undefined
  let resetHistory = false
  let stalls = 0
  let best = Infinity
  for (let round = 0; ; round++) {
    search.expanded = 0
    search.price = Math.min(
      ceiling,
      Math.fround(2.5 + Math.fround(round * Math.fround(0.85))),
    )
    saturatedRounds = search.price === ceiling ? saturatedRounds + 1 : 0
    // A final two-net dispute no longer needs the penalties accumulated
    // while all the other nets were moving. Retry the best arrangement
    // once against the actual occupied copper if negotiation stalls.
    if (stalls >= 6 && lastContest) {
      restoreContest({ search, nets, routes: lastContest, footprints })
      order = initialOrder.slice()
      resetHistory = true
      lastContest = undefined
      stalls = 0
      best = Infinity
    }
    const plateau = stalls >= 6
    // After three full passes at the ceiling, try the remaining exits
    // with existing copper held fixed before displacing another tree.
    const probe = wideDrillSpacing && saturatedRounds > 3
    const tryFreeExit = (plateau || probe) && grid.hasPadLaunches
    if (plateau) {
      search.price = wideDrillSpacing ? Math.sqrt(search.price) : 1.5
      stalls = 0
    }
    for (const net of order) {
      if (round && !net.conflicts && !net.misses) continue
      grid.stamp(net, -1)
      const { routes, misses } = net
      if (tryFreeExit) {
        // First try to resolve the crossing on free copper. A conflict
        // elsewhere on the board need not disrupt this tree.
        search.strict = true
        routeTree(net, search)
        search.strict = false
      }
      if (!tryFreeExit || net.misses) routeTree(net, search)
      if (net.misses > misses && routes.length) {
        net.routes = routes
        net.misses = misses
      }
      footprints.set(net, insert(net, search))
      yield
    }
    let missing = 0
    let conflicts = 0
    let cells = 0
    for (const net of nets) {
      cells += scan({ net, footprint: footprints.get(net)! }, search)
      missing += net.misses
      conflicts += net.conflicts
    }
    yield { round, missing, conflicts, cells, expanded: search.expanded }
    if (!missing && !conflicts) return
    const score = missing * 1000 + conflicts * 10 + cells
    // One remaining crossing is reported by both owners.
    const singleConflict = !missing && conflicts === 2
    if (wideDrillSpacing && !resetHistory && singleConflict && score < best) {
      lastContest = nets.map((net) => net.routes)
    }
    stalls = score < best ? 0 : stalls + 1
    best = Math.min(score, best)
    order.reverse()
  }
}
