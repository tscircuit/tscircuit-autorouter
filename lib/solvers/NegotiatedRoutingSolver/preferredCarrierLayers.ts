import type { TimingWindow } from "./refine"
import type { RoutingGrid } from "./RoutingGrid"
import type { Net, Point } from "./types"

interface SkewLimits {
  reference: number
  peers: number
  carrier?: { layer: string; distance: number }
}

function terminalDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

// Overlapping skew rules can refer to different pairs. Prefer the
// reference whose two ends are closest to the group, in either direction.
function closestCarrier({
  nets,
  fixedCarriers,
}: TimingWindow): SkewLimits["carrier"] {
  if (!nets.length || !fixedCarriers) return
  let closest: SkewLimits["carrier"]
  for (const { start, end, layer } of fixedCarriers) {
    let total = 0
    for (const { pins } of nets) {
      const [a, b] = pins
      total += Math.min(
        terminalDistance(a, start) + terminalDistance(b, end),
        terminalDistance(a, end) + terminalDistance(b, start),
      )
    }
    const mean = total / nets.length
    if (!closest || mean < closest.distance) closest = { layer, distance: mean }
  }
  return closest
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
  for (const window of windows) {
    const { nets, shortest, skew } = window
    const carrier = closestCarrier(window)
    const anchored = Number.isFinite(shortest)
    for (const net of nets) {
      const limit = limits.get(net) ?? { reference: Infinity, peers: Infinity }
      if (anchored) limit.reference = Math.min(limit.reference, skew)
      else limit.peers = Math.min(limit.peers, skew)
      if (
        carrier &&
        (!limit.carrier || carrier.distance < limit.carrier.distance)
      ) {
        limit.carrier = carrier
      }
      limits.set(net, limit)
    }
  }

  for (const [net, { reference, peers, carrier }] of limits) {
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
    const layer = band.find(
      (offset) => grid.board.layers[offset / grid.area] === carrier?.layer,
    )
    if (layer === undefined) preferred.set(net, [surface, ...band])
    else preferred.set(net, [surface, layer])
  }
  return preferred
}
