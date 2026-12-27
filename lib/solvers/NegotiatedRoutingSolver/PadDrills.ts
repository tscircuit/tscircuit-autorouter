import type { RoutingGrid } from "./RoutingGrid"
import type { Point } from "./types"

type Cell = number
type MaskKey = number

// Filled vias must fit inside the original pad. If there is no radial
// slack, the centre may need to be off-grid. Keep regular wire steps and
// index only the differences from the grid's standard drill stencils.
export class PadDrills {
  readonly centers = new Map<Cell, Point>()
  private readonly added = new Map<MaskKey, Cell[]>()
  private readonly removed = new Map<MaskKey, Cell[]>()

  constructor(private readonly grid: RoutingGrid) {
    const { board } = grid
    if (!board.allowViaInPad) return
    for (const pad of board.obstacles) {
      if (!pad.surfacePad || !pad.owner || !pad.round) continue
      if (pad.width !== pad.height) continue
      const slack = (pad.width - board.viaDiameter) / 2
      if (slack < -1e-7) continue
      const cell = grid.index(pad)
      const p = grid.point(cell)
      if (Math.hypot(p.x - pad.x, p.y - pad.y) <= slack + 1e-7) continue
      this.centers.set(cell, { x: pad.x, y: pad.y })
    }
  }

  private adjust({
    key,
    target,
    include,
  }: {
    key: MaskKey
    target: Cell
    include: boolean
  }): void {
    const map = include ? this.added : this.removed
    const cells = map.get(key)
    if (cells) cells.push(target)
    else map.set(key, [target])
  }

  indexMasks(): void {
    if (!this.centers.size) return
    const { widths, board } = this.grid
    const sizes = [...widths, board.viaDiameter]
    const gap = board.viaClearance ?? board.clearance
    for (const [profile, width] of sizes.entries()) {
      const clearance = gap + (board.viaDiameter + width) / 2
      const stencil = this.grid.stencils[widths.length][profile]
      const mask = new Set<number>()
      for (let t = 0; t < stencil.offsets.length; t++) {
        mask.add((stencil.dx[t] << 16) | (stencil.dy[t] & 0xffff))
      }
      for (const [cell, point] of this.centers)
        this.indexCenter({ cell, point, profile, clearance, mask })
    }
  }

  private indexCenter({
    cell,
    point,
    profile,
    clearance,
    mask,
  }: {
    cell: Cell
    point: Point
    profile: number
    clearance: number
    mask: Set<number>
  }): void {
    const { grid } = this
    const { pitch, columns, rows, widths, area } = grid
    const via = widths.length
    const cellX = cell % columns
    const cellY = (cell / columns) | 0
    // Either end can shift by half a grid step in each axis. Leave an
    // additional step for the diagonal wire between consecutive sites.
    const steps = Math.ceil(clearance / pitch) + 2
    const limit = clearance ** 2 + (profile === via ? 0 : pitch ** 2 / 2)
    for (let dy = -steps; dy <= steps; dy++) {
      const ny = cellY + dy
      if (ny < 0 || ny >= rows) continue
      for (let dx = -steps; dx <= steps; dx++) {
        const nx = cellX + dx
        if (nx < 0 || nx >= columns) continue
        const offset = dy * columns + dx
        const target = cell + offset
        if (profile === via && target < cell && this.centers.has(target))
          continue
        const q = profile === via ? grid.drillPoint(target) : grid.point(target)
        const distance = (point.x - q.x) ** 2 + (point.y - q.y) ** 2
        const blocked = distance < limit - 1e-8
        if (blocked === mask.has((dx << 16) | (dy & 0xffff))) continue
        // A wire must exclude the drill exactly when the drill excludes
        // that wire. The final bank holds the reverse drill-to-wire masks.
        this.adjust({
          key: profile * area + target,
          target: cell,
          include: blocked,
        })
        const reverse = profile === via ? via : via + 1 + profile
        this.adjust({ key: reverse * area + cell, target, include: blocked })
      }
    }
  }

  stampDrills({
    xy,
    profile,
    counts,
    delta,
  }: {
    xy: Cell
    profile: number
    counts: Int32Array
    delta: number
  }): void {
    const key = profile * this.grid.area + xy
    const add = this.added.get(key)
    const remove = this.removed.get(key)
    if (add) for (const q of add) counts[q] += delta
    if (remove) for (const q of remove) counts[q] -= delta
  }

  stampWire({
    xy,
    profile,
    delta,
  }: {
    xy: Cell
    profile: number
    delta: number
  }): void {
    const { area, tracks, widths, cells } = this.grid
    const key = (widths.length + 1 + profile) * area + xy
    for (const q of this.added.get(key) ?? []) {
      for (let v = q; v < cells; v += area)
        tracks[v * widths.length + profile] += delta
    }
    for (const q of this.removed.get(key) ?? []) {
      for (let v = q; v < cells; v += area)
        tracks[v * widths.length + profile] -= delta
    }
  }
}
