import type { GridSearch } from "./GridSearch"
import type { Net } from "./types"

type PendingPin = { pin: number; distance: number; target: number }

// Only the newest tree vertex can improve a pending pin's closest target.
// Maintaining this minimum keeps tree construction quadratic in pin count.
function updateTargets(
  { pending, cell, net }: { pending: PendingPin[]; cell: number; net: Net },
  { grid }: GridSearch,
): void {
  const { area, columns } = grid
  const x = cell % columns
  const y = Math.floor((cell % area) / columns)
  for (const entry of pending) {
    const start = net.pins[entry.pin].cell
    const dx = Math.abs((start % columns) - x)
    const dy = Math.abs(Math.floor((start % area) / columns) - y)
    const distance = Math.max(dx, dy) + 0.414214 * Math.min(dx, dy)
    if (distance >= entry.distance) continue
    entry.distance = distance
    entry.target = cell
  }
}

// Grow a minimum-span tree. All copper in this tree is a possible target,
// including the entire vertical extent of an existing barrel.
export function routeTree(
  net: Net,
  search: GridSearch,
  targetMode: "pins" | "copper" = "pins",
): void {
  const { grid } = search
  search.mark++
  const pending: PendingPin[] = []
  const tree: number[] = []
  const barrels: number[] = []
  const via = grid.widths.length
  const clearance = grid.offsets[via][via]
  for (const [i, p] of net.pins.entries()) {
    if (p.joined) tree.push(i)
    if (p.joined || (net.plane && p.plated)) search.markContact(p)
    else pending.push({ pin: i, distance: Infinity, target: -1 })
  }
  // A depth band is a preference. After both directions have failed,
  // reopen the full legal domain on the next negotiation round.
  const retry = net.timed && net.misses > 0
  if (retry) search.preferredLayers.delete(net)
  if (net.misses && pending.length === 2) pending.reverse()
  net.routes = []
  net.misses = 0
  if (!net.plane && !tree.length) {
    const root =
      net.rootPortId === undefined
        ? 0
        : pending.findIndex(({ pin }) => net.pins[pin].id === net.rootPortId)
    const [{ pin: start }] = pending.splice(root, 1)
    tree.push(start)
    search.markContact(net.pins[start])
  }
  for (const pin of tree)
    updateTargets({ pending, cell: net.pins[pin].cell, net }, search)
  while (pending.length) {
    let index = 0
    for (let i = 1; i < pending.length; i++) {
      if (pending[i].distance < pending[index].distance) index = i
    }
    const [{ pin, target }] = pending.splice(index, 1)
    const branch = search.find(net, { pin, target, retry })
    if (!branch) {
      if (!net.plane && net.pins.length === 2) {
        search.mark++
        search.markContact(net.pins[pin])
        const reversed = search.find(net, {
          retry,
          pin: tree[0],
          target: net.pins[pin].cell,
        })
        if (reversed) {
          net.routes.push(reversed)
          break
        }
      }
      net.misses++
      continue
    }
    // While negotiating, use pin distances to keep pricing rounds cheap.
    // During final refinement a parallel run can tap anywhere along the
    // accepted tree, so steer toward its nearest point, not just its ends.
    if (targetMode === "copper") {
      for (const cell of branch.path)
        updateTargets({ pending, cell, net }, search)
    } else {
      updateTargets({ pending, cell: net.pins[pin].cell, net }, search)
    }
    search.markContact(net.pins[pin])
    net.routes.push(branch)
    for (const q of grid.occupied(branch)) {
      if (q < grid.cells) {
        search.tree[q] = search.mark
        continue
      }
      const xy = q % grid.area
      barrels.push(xy)
      search.markBarrel(xy)
      grid.padDrills.stampDrills({
        xy,
        profile: via,
        counts: grid.noDrill,
        delta: 1,
      })
      for (let i = 0; i < clearance.length; i++)
        grid.noDrill[xy + clearance[i]]++
    }
  }
  for (const xy of barrels) {
    grid.padDrills.stampDrills({
      xy,
      profile: via,
      counts: grid.noDrill,
      delta: -1,
    })
    for (let i = 0; i < clearance.length; i++) grid.noDrill[xy + clearance[i]]--
  }
}
