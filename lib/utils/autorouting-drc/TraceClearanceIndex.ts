import type { Bounds } from "@tscircuit/math-utils"
import RBush from "rbush"

type Region = Bounds & { layers: string[]; clearance: number }

/** Broad phase only. The exact distance check uses the two owners' rules. */
export class TraceClearanceIndex {
  private readonly regions = new RBush<Region>()

  add(bounds: Bounds, layers: string[], clearance: number, radius = 0): void {
    const margin = clearance + radius
    this.regions.insert({
      minX: bounds.minX - margin,
      minY: bounds.minY - margin,
      maxX: bounds.maxX + margin,
      maxY: bounds.maxY + margin,
      layers,
      clearance,
    })
  }

  getClearance(bounds: Bounds, layers: string | string[], radius = 0): number {
    const nearby = this.regions.search({
      minX: bounds.minX - radius,
      minY: bounds.minY - radius,
      maxX: bounds.maxX + radius,
      maxY: bounds.maxY + radius,
    })
    let margin = 0
    for (const region of nearby) {
      if (
        typeof layers === "string"
          ? region.layers.includes(layers)
          : region.layers.some((layer) => layers.includes(layer))
      ) {
        margin = Math.max(margin, region.clearance)
      }
    }
    return margin
  }
}
