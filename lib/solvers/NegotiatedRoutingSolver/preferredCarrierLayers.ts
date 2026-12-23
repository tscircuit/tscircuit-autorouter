import type { TimingWindow } from "./refine"
import type { RoutingGrid } from "./RoutingGrid"
import type { Net } from "./types"

interface SkewLimits {
  reference: number
  peers: number
}

// A round trip across a thick dielectric can consume the entire skew
// budget. Keep tightly referenced signals near their launch surface.
// Groups constrained more tightly to each other can share the deeper
// channels, since the extra distance is common to the group.
export function preferredCarrierLayers({
  grid,
  windows,
}: {
  grid: RoutingGrid
  windows: TimingWindow[]
}): Map<Net, number[]> {
  const preferred = new Map<Net, number[]>()
  if (!grid.board.layerDepths) return preferred

  const limits = new Map<Net, SkewLimits>()
  for (const { nets, shortest, skew } of windows) {
    const anchored = Number.isFinite(shortest)
    for (const net of nets) {
      const limit = limits.get(net) ?? { reference: Infinity, peers: Infinity }
      if (anchored) limit.reference = Math.min(limit.reference, skew)
      else limit.peers = Math.min(limit.peers, skew)
      limits.set(net, limit)
    }
  }

  for (const [net, { reference, peers }] of limits) {
    if (!Number.isFinite(reference)) continue
    const launch = net.pins[0].cell
    const surface = launch - (launch % grid.area)
    const distance = (offset: number) => 2 * grid.viaTravel(surface, offset)
    const layers = net.layerOffsets.filter((offset) => offset !== surface)
    layers.sort((a, b) => distance(a) - distance(b))

    let gap = Math.min(reference, peers)
    let split = 0
    for (let i = 1; i < layers.length; i++) {
      const difference = distance(layers[i]) - distance(layers[i - 1])
      if (difference <= gap) continue
      gap = difference
      split = i
    }
    if (!split) continue
    const deep = peers < reference
    const band = deep ? layers.slice(split) : layers.slice(0, split)
    preferred.set(net, [surface, ...band])
  }
  return preferred
}
