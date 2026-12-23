import { canMove } from "./refine"
import type { RoutingGrid } from "./RoutingGrid"
import type { Net, PortId, Terminal } from "./types"

// Flood only the surface opening around the pad. An endpoint with a
// reachable sibling on the same layer does not require a dedicated drill.
function exits(
  { net, pin }: { net: Net; pin: Terminal },
  grid: RoutingGrid,
): number[] | undefined {
  const queue = [pin.cell]
  const visited = new Set(queue)
  const sites = []
  for (let i = 0; i < queue.length && sites.length < 16; i++) {
    const a = queue[i]
    if (grid.canDrill(a % grid.area, net.id)) sites.push(a % grid.area)
    if (a !== pin.cell && net.pins.some((p) => p.cell === a)) return
    for (const d of grid.directions) {
      if (visited.has(a + d) || !canMove(grid, { net, a, d })) continue
      visited.add(a + d)
      queue.push(a + d)
    }
  }
  return sites
}

export function terminalAccess(grid: RoutingGrid): Map<PortId, number[]> {
  const choices = new Map<PortId, number[]>()
  for (const net of grid.nets.values()) {
    for (const pin of net.pins) {
      if (pin.joined || pin.plated) continue
      const cells = exits({ net, pin }, grid)
      if (cells) choices.set(pin.id, cells)
    }
  }
  return choices
}
