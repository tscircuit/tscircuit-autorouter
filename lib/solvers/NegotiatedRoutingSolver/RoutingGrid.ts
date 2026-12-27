import {
  applyToPoint,
  compose,
  rotateDEG,
  translate,
} from "transformation-matrix"
import { PadDrills } from "./PadDrills"
import type { Board, Branch, Net, NetId, Point, Shape } from "./types"

type Boundary = { nx: number; ny: number; offset: number }

export interface ClearanceStencil {
  offsets: Int32Array
  dx: Int16Array
  dy: Int16Array
  radius: number
}

function inwardNormals(vertices: Point[]): Boundary[] {
  const center = {
    x: vertices.reduce((sum, p) => sum + p.x, 0) / vertices.length,
    y: vertices.reduce((sum, p) => sum + p.y, 0) / vertices.length,
  }
  const planes = []
  for (const [i, a] of vertices.entries()) {
    const b = vertices[(i + 1) % vertices.length]
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    if (length < 1e-10) continue
    const sign = Math.sign(dx * (center.y - a.y) - dy * (center.x - a.x))
    const nx = (-sign * dy) / length
    const ny = (sign * dx) / length
    const offset = nx * a.x + ny * a.y
    if (!sign || vertices.some((p) => nx * p.x + ny * p.y < offset - 1e-7)) {
      throw Error("Expected a convex board outline")
    }
    planes.push({ nx, ny, offset })
  }
  if (planes.length < 3) throw Error("Invalid outline")
  return planes
}

// XY is in board millimetres. Linear indices cover each routing layer in
// order, followed by a single shared plane for through-drill occupancy.
export class RoutingGrid {
  readonly ox: number
  readonly oy: number
  readonly pitch: number
  private readonly depths: number[]
  readonly columns: number
  readonly rows: number
  readonly area: number
  readonly cells: number
  readonly directions: number[]
  readonly widths: number[]
  readonly nets = new Map<NetId, Net>()
  readonly diagonalClear: Uint8Array
  readonly pad: Int32Array
  readonly tracks: Int32Array
  readonly drills: Int32Array
  readonly noDrill: Int32Array
  private readonly viaPadOwner: Int32Array
  readonly hasPadLaunches: boolean = false
  readonly noPlane: Uint8Array
  readonly padDrills: PadDrills
  readonly offsets: Int32Array[][]
  readonly stencils: ClearanceStencil[][]
  private readonly maxStencilRadius: number
  constructor(readonly board: Board) {
    const { anchor, outline, layers, pitch, nets } = board
    const xs = outline.map((p) => p.x)
    const ys = outline.map((p) => p.y)
    if (
      !(pitch > 0) ||
      !(board.viaDiameter > 0) ||
      layers.length < 2 ||
      new Set(layers).size !== layers.length
    ) {
      throw Error("Invalid routing pitch, via diameter or layer stack")
    }
    this.depths = layers.map((layer) => {
      if (!board.layerDepths) return 0
      const depth = board.layerDepths[layer]
      if (!Number.isFinite(depth))
        throw Error("Missing copper depth for " + layer)
      return depth
    })
    this.pitch = pitch
    this.ox =
      anchor.x - Math.floor((anchor.x - Math.min(...xs)) / pitch) * pitch
    this.oy =
      anchor.y - Math.floor((anchor.y - Math.min(...ys)) / pitch) * pitch
    const w = 1 + Math.floor((Math.max(...xs) - this.ox) / pitch)
    const h = 1 + Math.floor((Math.max(...ys) - this.oy) / pitch)
    this.columns = w
    this.rows = h
    this.area = w * h
    this.cells = this.area * layers.length
    this.directions = [1, w + 1, w, w - 1, -1, -w - 1, -w, 1 - w]
    this.widths = [...new Set(nets.map((n) => n.width))].sort((a, b) => a - b)
    const profiles = this.widths.length
    const drillGap = board.viaClearance ?? board.clearance
    const largest = Math.max(board.viaDiameter, ...this.widths)
    const disk = Math.ceil(
      (Math.max(board.clearance, drillGap) + largest) / pitch,
    )
    const maskBytes = 4 * (profiles + 1) ** 2 * (2 * disk + 1) ** 2
    const bytes = this.cells * (32 + 9 * profiles) + 52 * this.area + maskBytes
    if (
      !Number.isFinite(bytes) ||
      !profiles ||
      bytes > 2 ** 30 ||
      this.area <= 0
    ) {
      throw Error("Invalid routing grid or working set exceeds 1 GiB")
    }
    if (
      board.edgeClearance < pitch ||
      board.clearance <= 0 ||
      drillGap < board.clearance ||
      this.widths[0] <= 0
    ) {
      throw Error("Invalid routing clearance or trace width")
    }
    this.pad = new Int32Array(this.cells * profiles)
    this.diagonalClear = new Uint8Array(this.pad.length).fill(1)
    this.tracks = new Int32Array(this.cells * profiles)
    this.drills = new Int32Array(this.area)
    this.noDrill = new Int32Array(this.area)
    this.viaPadOwner = new Int32Array(this.area)
    this.noPlane = new Uint8Array(this.area)
    for (const [i, n] of nets.entries()) {
      if (this.nets.has(n.key) || !n.pins.length || !(n.width > 0)) {
        throw Error("Invalid or duplicate routing request")
      }
      const pins = n.pins.map((pin) => {
        const z = layers.indexOf(pin.layers[0])
        // Check coordinates before flattening. A pin past the right edge
        // would otherwise wrap to the start of the next row.
        const x = Math.round((pin.x - this.ox) / pitch)
        const y = Math.round((pin.y - this.oy) / pitch)
        if (!(z >= 0 && x >= 0 && x < w && y >= 0 && y * w < this.area)) {
          throw Error("Terminal outside routing domain")
        }
        const cell = x + y * w + z * this.area
        return { ...pin, cell, joined: false, plated: false }
      })
      const layerOffsets = layers.flatMap((layer, z) => {
        if (n.allowedLayers && !n.allowedLayers.includes(layer)) return []
        return [z * this.area]
      })
      if (!layerOffsets.length) throw Error("Empty routing layer domain")
      this.nets.set(n.key, {
        layerOffsets,
        ...n,
        pins,
        id: i + 1,
        profile: this.widths.indexOf(n.width),
        timed: false,
        limit: Infinity,
        misses: 0,
        conflicts: 0,
        routes: [],
      })
    }
    this.padDrills = new PadDrills(this)
    this.markEdges()
    for (const o of board.obstacles) this.addObstacle(o)
    for (const net of this.nets.values()) {
      for (const pin of net.pins) {
        const xy = pin.cell % this.area
        if (this.viaPadOwner[xy] === net.id && this.canDrill(xy, net.id))
          this.hasPadLaunches = true
        const offset = pin.cell - xy
        if (!pin.plated && !net.layerOffsets.includes(offset)) {
          throw Error("Surface terminal outside allowed routing layers")
        }
      }
    }
    const sizes = [...this.widths, board.viaDiameter]
    this.stencils = sizes.map((a, i) =>
      sizes.map((b, j) =>
        this.clearanceStencil(
          (a + b) / 2 +
            (i === profiles || j === profiles ? drillGap : board.clearance),
          i < profiles && j < profiles,
        ),
      ),
    )
    this.offsets = this.stencils.map((row) => row.map((s) => s.offsets))
    this.maxStencilRadius = Math.max(
      0,
      ...this.stencils.flatMap((row) => row.map((s) => s.radius)),
    )
    this.padDrills.indexMasks()
  }

  drillPoint(xy: number): Point {
    return this.padDrills.centers.get(xy % this.area) ?? this.point(xy)
  }

  // A through drill occupies the stack, but the unused stub is not in series.
  viaTravel(from: number, to: number): number {
    const start = this.depths[Math.floor(from / this.area)]
    const end = this.depths[Math.floor(to / this.area)]
    return Math.abs(end - start)
  }

  index(p: Point): number {
    return (
      Math.round((p.x - this.ox) / this.pitch) +
      Math.round((p.y - this.oy) / this.pitch) * this.columns
    )
  }

  point(cell: number): Point {
    return {
      x: this.ox + (cell % this.columns) * this.pitch,
      y: this.oy + Math.floor((cell % this.area) / this.columns) * this.pitch,
    }
  }

  private markEdges(): void {
    const planes = inwardNormals(this.board.outline)
    const { edgeClearance, viaDiameter } = this.board
    const profiles = this.widths.length
    for (let cell = 0; cell < this.area; cell++) {
      const { x, y } = this.point(cell)
      let space = Infinity
      for (const { nx, ny, offset } of planes)
        space = Math.min(space, x * nx + y * ny - offset)
      space -= edgeClearance
      const drill = this.padDrills.centers.get(cell)
      let drillSpace = space
      if (drill) {
        drillSpace = Infinity
        for (const { nx, ny, offset } of planes) {
          const gap = drill.x * nx + drill.y * ny - offset - edgeClearance
          drillSpace = Math.min(drillSpace, gap)
        }
      }
      if (drillSpace < viaDiameter / 2 - 1e-8) this.noDrill[cell] = 1
      if (space >= this.widths[profiles - 1] / 2) continue
      for (let v = cell; v < this.cells; v += this.area) {
        for (let k = 0; k < profiles; k++) {
          if (space < this.widths[k] / 2 - 1e-8) this.pad[v * profiles + k] = -1
        }
      }
    }
  }

  canDrill(xy: number, id: number): boolean {
    const owner = this.viaPadOwner[xy]
    return !this.noDrill[xy] && (!owner || owner === id)
  }

  // A rectangular pad, slot or round-ended wire has a signed distance to
  // its inner rectangle minus its end radius. No staircase approximation.
  addObstacle(o: Shape): void {
    const { layers, clearance, viaDiameter, holeClearance } = this.board
    const net = o.owner === undefined ? undefined : this.nets.get(o.owner)
    const owner = net?.id ?? -1
    const zs = layers.flatMap((l, i) => (o.layers.includes(l) ? [i] : []))
    if (net && zs.length === layers.length) {
      for (const p of net.pins) {
        if (Math.hypot(p.x - o.x, p.y - o.y) < 0.01) p.plated = true
      }
    }
    const drillGap = o.mechanicalHole
      ? holeClearance
      : (this.board.viaClearance ?? clearance)
    let gap = o.mechanicalHole || o.via ? drillGap : clearance
    if (o.surfacePad) gap = this.board.traceToPadClearance ?? clearance
    const viaInPad = this.board.allowViaInPad && o.surfacePad && net
    const radius = o.round ? Math.min(o.width, o.height) / 2 : 0
    const boardToObstacleTransform = compose(
      rotateDEG(-o.angle),
      translate(-o.x, -o.y),
    )
    const profiles = this.widths.length
    // For a diagonal with length L, squared clearance to any point can
    // drop by at most L²/4 between the endpoints. Certify both ends so a
    // chamfer can pass a corner even when an unused side cell is blocked.
    const limits = this.widths.map(
      (width) => Math.hypot(width / 2 + gap, this.pitch / Math.SQRT2) - gap,
    )
    // An axial step can graze a rotated pad corner between its endpoints.
    // Bound its sagitta using half of one axial step.
    const axialLimits = this.widths.map((width) => {
      if (!o.round && o.angle % 90 === 0) return width / 2
      return Math.hypot(width / 2 + gap, this.pitch / 2) - gap
    })
    const maxWidth = this.widths[profiles - 1]
    const extent =
      (Math.hypot(o.width, o.height) + Math.max(maxWidth, viaDiameter)) / 2 +
      Math.max(gap, drillGap)
    const r = Math.ceil(extent / this.pitch) + 1
    const centerX = Math.round((o.x - this.ox) / this.pitch)
    const centerY = Math.round((o.y - this.oy) / this.pitch)
    const minRow = Math.max(0, centerY - r)
    const maxRow = Math.min(this.rows - 1, centerY + r)
    const minCol = Math.max(0, centerX - r)
    const maxCol = Math.min(this.columns - 1, centerX + r)
    for (let row = minRow; row <= maxRow; row++) {
      for (let col = minCol; col <= maxCol; col++) {
        const cell = row * this.columns + col
        const local = applyToPoint(boardToObstacleTransform, this.point(cell))
        const dx = Math.max(0, Math.abs(local.x) - o.width / 2 + radius)
        const dy = Math.max(0, Math.abs(local.y) - o.height / 2 + radius)
        const space = Math.sqrt(dx * dx + dy * dy) - radius - gap
        const drill = this.padDrills.centers.get(cell)
        const localDrill = drill
          ? applyToPoint(boardToObstacleTransform, drill)
          : local
        const u = Math.abs(localDrill.x) - o.width / 2
        const v = Math.abs(localDrill.y) - o.height / 2
        const drillSpace =
          Math.hypot(Math.max(0, u + radius), Math.max(0, v + radius)) - radius
        if (o.pourExclusion || o.viaExclusion) {
          // Plane cutouts and keepouts can both allow wires. Only a
          // keepout forbids an unrelated through barrel at the same XY.
          if (o.pourExclusion && drillSpace - gap < viaDiameter / 2)
            this.noPlane[cell] = 1
          if (o.viaExclusion && drillSpace <= viaDiameter / 2 + 1e-6)
            this.noDrill[cell] = 1
          continue
        }
        if (drillSpace < viaDiameter / 2 + drillGap - 1e-7) {
          // A filled through via can land on the matching SMT pad only
          // if the entire annulus fits. Check both faces independently.
          const inside = o.round ? -drillSpace : -Math.max(u, v)
          const previous = this.viaPadOwner[cell]
          if (
            !viaInPad ||
            inside < viaDiameter / 2 - 1e-7 ||
            (previous && previous !== owner)
          ) {
            this.noDrill[cell] = 1
          } else {
            this.viaPadOwner[cell] = owner
          }
        }
        if (space > limits[profiles - 1]) continue
        for (const z of zs) {
          const base = (cell + z * this.area) * profiles
          for (let k = 0; k < profiles; k++) {
            if (space < limits[k]) this.diagonalClear[base + k] = 0
            if (space >= axialLimits[k] - 1e-7) continue
            const prev = this.pad[base + k]
            this.pad[base + k] = prev && prev !== owner ? -1 : owner
          }
        }
      }
    }
  }

  private clearanceStencil(
    radius: number,
    diagonal: boolean,
  ): ClearanceStencil {
    const offsets: number[] = []
    const dx: number[] = []
    const dy: number[] = []
    const steps = Math.ceil(radius / this.pitch)
    let maxStep = 0
    for (let j = -steps; j <= steps; j++) {
      for (let i = -steps; i <= steps; i++) {
        const between =
          diagonal &&
          Math.abs(Math.abs(i) - Math.abs(j)) === 1 &&
          (this.pitch * (Math.abs(i) + Math.abs(j))) / Math.SQRT2 <
            radius - 1e-8
        if (between || this.pitch ** 2 * (i * i + j * j) < radius ** 2 - 1e-8) {
          offsets.push(j * this.columns + i)
          dx.push(i)
          dy.push(j)
          maxStep = Math.max(maxStep, Math.abs(i), Math.abs(j))
        }
      }
    }
    return {
      offsets: Int32Array.from(offsets),
      dx: Int16Array.from(dx),
      dy: Int16Array.from(dy),
      radius: maxStep,
    }
  }

  isInterior(xy: number, radius: number): boolean {
    const col = xy % this.columns
    const row = (xy / this.columns) | 0
    return (
      col >= radius &&
      col < this.columns - radius &&
      row >= radius &&
      row < this.rows - radius
    )
  }

  forEachInBounds(
    cell: number,
    stencil: ClearanceStencil,
    visit: (target: number) => void,
  ): void {
    const xy = cell % this.area
    const { offsets, dx, dy, radius } = stencil
    if (this.isInterior(xy, radius)) {
      for (let t = 0; t < offsets.length; t++) visit(cell + offsets[t])
      return
    }
    const col = xy % this.columns
    const row = (xy / this.columns) | 0
    for (let t = 0; t < offsets.length; t++) {
      const nx = col + dx[t]
      const ny = row + dy[t]
      if (nx < 0 || nx >= this.columns || ny < 0 || ny >= this.rows) continue
      visit(cell + offsets[t])
    }
  }

  occupied({ path, planeDrop }: Branch): number[] {
    const cells = []
    let last = path[0]
    for (const cell of path) {
      cells.push(cell)
      if (Math.abs(cell - last) >= this.area)
        cells.push(this.cells + (cell % this.area))
      last = cell
    }
    if (planeDrop) cells.push(this.cells + (last % this.area))
    return cells
  }

  stamp(net: Net, delta: 1 | -1): void {
    const { area, cells, columns, rows, tracks, drills, stencils } = this
    const profiles = this.widths.length
    const maxRadius = this.maxStencilRadius
    for (const branch of net.routes) {
      for (const q of this.occupied(branch)) {
        const through = q >= cells
        const xy = q % area
        const col = xy % columns
        const row = (xy / columns) | 0
        const interior =
          col >= maxRadius &&
          col < columns - maxRadius &&
          row >= maxRadius &&
          row < rows - maxRadius
        const mask = stencils[through ? profiles : net.profile]
        for (let k = 0; k < profiles; k++) {
          if (through) this.padDrills.stampWire({ xy, profile: k, delta })
          const { offsets: stencil, dx, dy } = mask[k]
          if (interior) {
            for (let t = 0; t < stencil.length; t++) {
              const shift = stencil[t]
              if (!through) {
                tracks[(q + shift) * profiles + k] += delta
                continue
              }
              for (let v = xy + shift; v < cells; v += area)
                tracks[v * profiles + k] += delta
            }
          } else {
            for (let t = 0; t < stencil.length; t++) {
              const nx = col + dx[t]
              const ny = row + dy[t]
              if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue
              const shift = stencil[t]
              if (!through) {
                tracks[(q + shift) * profiles + k] += delta
                continue
              }
              for (let v = xy + shift; v < cells; v += area)
                tracks[v * profiles + k] += delta
            }
          }
        }
        if (this.padDrills.centers.size) {
          const profile = through ? profiles : net.profile
          this.padDrills.stampDrills({ xy, profile, counts: drills, delta })
        }
        const { offsets: drillMask, dx: drillDx, dy: drillDy } = mask[profiles]
        if (interior) {
          for (let t = 0; t < drillMask.length; t++)
            drills[xy + drillMask[t]] += delta
        } else {
          for (let t = 0; t < drillMask.length; t++) {
            const nx = col + drillDx[t]
            const ny = row + drillDy[t]
            if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) continue
            drills[xy + drillMask[t]] += delta
          }
        }
      }
    }
  }
}
