import { getCopperLayerNames } from "@tscircuit/solver-utils/connection-tree-routing/internals"
import type { SimpleRouteJson } from "lib/types"
import { getBgaSignalLayers } from "./getBgaSignalLayers"

// Core includes routing padding in bounds. Keep the actual board edges when
// converting a four-sided, axis-aligned outline to the tap grid's rectangle.
function getTapBounds({
  outline,
  bounds,
}: SimpleRouteJson): SimpleRouteJson["bounds"] | undefined {
  if (!outline?.length) return bounds
  const first = outline[0]!
  const last = outline.at(-1)!
  const closed = first.x === last.x && first.y === last.y
  const corners = closed ? outline.slice(0, -1) : outline
  if (corners.length !== 4) return
  for (const [i, point] of corners.entries()) {
    const next = corners[(i + 1) % 4]!
    const opposite = corners[(i + 2) % 4]!
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    if (point.x !== next.x && point.y !== next.y) return
    if (point.x === opposite.x || point.y === opposite.y) return
  }
  const other = corners[2]!
  return {
    minX: Math.max(bounds.minX, Math.min(first.x, other.x)),
    maxX: Math.min(bounds.maxX, Math.max(first.x, other.x)),
    minY: Math.max(bounds.minY, Math.min(first.y, other.y)),
    maxY: Math.min(bounds.maxY, Math.max(first.y, other.y)),
  }
}

/** A through drill can cross a non-routing plane. Only omit those pours
 * from the grid. Final DRC still sees the complete original board. */
export function getRectangularTapBoard(
  srj: SimpleRouteJson,
): SimpleRouteJson | undefined {
  const bounds = getTapBounds(srj)
  if (!bounds || bounds.minX >= bounds.maxX || bounds.minY >= bounds.maxY)
    return
  const layers = getCopperLayerNames(srj.layerCount)
  const signal = new Set(getBgaSignalLayers(srj).map((z) => layers[z]))
  for (const pad of srj.obstacles) {
    if (!pad.isCopperPour) continue
    if (
      !pad.layers.length ||
      pad.layers.some((layer) => !layers.includes(layer) || signal.has(layer))
    )
      return
  }
  return {
    ...srj,
    bounds,
    outline: undefined,
    obstacles: srj.obstacles.filter((o) => !o.isCopperPour),
  }
}
