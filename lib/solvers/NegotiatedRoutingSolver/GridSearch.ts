import { preferredCarrierLayers } from "./preferredCarrierLayers"
import type { TimingWindow } from "./refine"
import { Frontier } from "./Frontier"
import type { RoutingGrid } from "./RoutingGrid"
import type { Branch, Net, Terminal } from "./types"

const f = Math.fround
const diagonal = f(1.414214)
const bendCost = 1.25
const fullSearchBudget = 240_000
const escapeSearchBudget = 40_000

interface Step {
  cell: number
  from: number
  cost: number
  travel: number
  drills: number
  lastDrill: number
}

export class GridSearch {
  readonly negotiatedDrillCost: number
  readonly wideDrillSpacing: boolean

  // Limit only provisional attempts to find a free exit. Final refinement
  // and regular negotiation both retain the full search budget.
  private get probingExit(): boolean {
    return this.wideDrillSpacing && this.strict && this.price > 0
  }

  readonly history: Float32Array
  readonly tree: Uint32Array
  private readonly seen: Uint32Array
  private readonly best: Float32Array
  private readonly parent: Int32Array
  private readonly distances: Float32Array
  private readonly viaCounts: Uint8Array
  private readonly lastVia: Int32Array
  private readonly frontier = new Frontier()
  // This entry is copied into the heap before the next expansion.
  private readonly entry = { cell: 0, cost: 0, score: 0 }
  private epoch = 0
  private target = 0
  private targetLayer = 0
  private singleTargetLayer = false
  private x = 0
  private y = 0
  private net!: Net
  private weight = 0
  mark = 0
  price = 0
  expanded = 0
  strict = false

  get drillCost(): number {
    return 2.5 / this.grid.pitch
  }

  readonly preferredLayers: Map<Net, number[]>

  constructor(
    readonly grid: RoutingGrid,
    windows: TimingWindow[] = [],
  ) {
    const { board, pitch, hasPadLaunches } = grid
    const gap = board.viaClearance ?? board.clearance
    this.wideDrillSpacing = hasPadLaunches && gap > board.clearance
    // On boards with extra drill clearance an early detour can occupy
    // several neighbouring exits. Price a provisional hop in grid steps
    // across two drill pitches. Refinement uses the full physical cost.
    this.negotiatedDrillCost = this.wideDrillSpacing
      ? Math.min(32, 2 * Math.ceil((board.viaDiameter + gap) / pitch))
      : 32
    this.preferredLayers = preferredCarrierLayers({ grid, windows })
    // A bus can return to its launch layer only after leaving its carrier.
    // Track the return separately so it cannot be pruned by a cheaper launch.
    const states = grid.cells + grid.area
    this.history = new Float32Array(states)
    this.tree = new Uint32Array(grid.cells)
    this.seen = new Uint32Array(states)
    this.best = new Float32Array(states)
    this.parent = new Int32Array(states)
    this.distances = new Float32Array(states)
    this.viaCounts = new Uint8Array(states)
    this.lastVia = new Int32Array(states)
  }

  markContact(pin: Terminal): void {
    this.tree[pin.cell] = this.mark
    if (pin.plated) this.markBarrel(pin.cell)
  }

  markBarrel(cell: number): void {
    const { cells, area } = this.grid
    for (let v = cell % area; v < cells; v += area) this.tree[v] = this.mark
  }

  private push({ cell, cost, from, travel, drills, lastDrill }: Step): void {
    const { area, cells, columns, pitch } = this.grid
    let index = cell
    if (this.net.timed && drills === 2) index = cells + (cell % area)
    if (this.seen[index] === this.epoch && this.best[index] <= cost) return
    if (this.seen[index] === this.epoch + 1) return
    const dx = Math.abs((cell % columns) - this.x)
    const dy = Math.abs((((cell % area) / columns) | 0) - this.y)
    const estimate = f(Math.max(dx, dy) + f(f(0.414214) * Math.min(dx, dy)))
    if (this.net.timed && f(travel + estimate) * pitch > this.net.limit) return
    this.seen[index] = this.epoch
    this.best[index] = cost
    this.parent[index] = from
    this.viaCounts[index] = drills
    this.distances[index] = travel
    this.lastVia[index] = lastDrill
    const entry = this.entry
    entry.cell = index
    entry.cost = cost
    // A two-terminal path must pay for the remaining layer transitions
    // even when a straight line on the current layer looks cheaper.
    let score = cost + f(this.weight * estimate)
    if (this.singleTargetLayer && Math.floor(cell / area) !== this.targetLayer)
      score += this.strict ? this.drillCost : this.negotiatedDrillCost
    entry.score = f(score)
    this.frontier.push(entry)
  }

  private trace(end: number): number[] {
    const { cells, area } = this.grid
    const path: number[] = []
    const offset = this.target - (this.target % area)
    for (let i = end; i >= 0; i = this.parent[i]) {
      path.push(i >= cells ? i - cells + offset : i)
    }
    return path.reverse()
  }

  private tooClose(a: number, b: number): boolean {
    const { board } = this.grid
    const p = this.grid.drillPoint(a)
    const q = this.grid.drillPoint(b)
    const gap = board.viaClearance ?? board.clearance
    return Math.hypot(p.x - q.x, p.y - q.y) < board.viaDiameter + gap - 1e-8
  }

  find(
    net: Net,
    request: { pin: number; target: number; retry?: boolean },
  ): Branch | undefined {
    this.net = net
    this.target = request.target
    const { area, columns } = this.grid
    this.targetLayer = Math.floor(this.target / area)
    // With direct pad exits the very first step can head to any layer.
    // Use the target layer only if there is exactly one destination.
    this.singleTargetLayer =
      this.grid.hasPadLaunches &&
      !net.timed &&
      !net.plane &&
      net.pins.length === 2 &&
      !net.pins.some((p) => p.plated)
    this.x = this.target % columns
    this.y = Math.floor((this.target % area) / columns)
    // A plane has no single destination. Search outward by cost.
    this.weight = f(this.strict ? 1.08 : 1.7)
    if (this.probingExit) this.weight = 2
    if (net.plane) this.weight = 0
    const branch = this.search(request.pin, "direct")
    if (!branch) return
    // When both launch directions failed, charge the first drill for the
    // mandatory step off its barrel before comparing it with existing paths.
    const mode = request.retry ? "prepaid" : "separated"
    let last = -1
    for (let i = 1; i < branch.path.length; i++) {
      const q = branch.path[i]
      if (Math.abs(q - branch.path[i - 1]) < area) continue
      if (last >= 0 && this.tooClose(last, q % area)) {
        const spaced = this.search(request.pin, mode)
        if (spaced || !this.preferredLayers.has(net)) return spaced
        // A cheaper new drill can displace an existing path before its
        // first step. Account for that step before giving up this band.
        return this.search(request.pin, "prepaid")
      }
      last = q % area
    }
    // The final plane drop is implicit in the path.
    if (branch.planeDrop && last >= 0) {
      const drop = branch.path.at(-1)! % area
      if (this.tooClose(last, drop)) return this.search(request.pin, mode)
    }
    return branch
  }

  private search(
    pin: number,
    mode: "direct" | "separated" | "prepaid",
  ): Branch | undefined {
    const checkDrills = mode !== "direct"
    const { grid, net, frontier, history, parent, strict, price, seen, best } =
      this
    const { area, cells, pad, tracks, drills, columns, directions } = grid
    const { id, profile, timed, plane } = net
    const profiles = grid.widths.length
    const contact = net.pins[pin]
    const start = contact.cell
    const stepInfo: Step = {
      cell: start,
      cost: 0,
      from: -1,
      travel: 0,
      drills: 0,
      lastDrill: -1,
    }
    const landing = this.target - (this.target % area)
    // Direct pad launches create competing wavefronts from the start.
    // Settle a state once during negotiation. Keep cheaper arrivals open
    // for length-constrained paths, strict refinement and surface escapes.
    const settle =
      grid.hasPadLaunches && !strict && (!timed || !Number.isFinite(net.limit))
    const epoch = (this.epoch += 2)
    frontier.size = 0
    const layers = this.preferredLayers.get(net) ?? net.layerOffsets
    for (const offset of layers) {
      const v = offset + (start % area)
      if (!contact.plated && v !== start) continue
      const owner = pad[v * profiles + profile]
      if (owner && owner !== id) continue
      stepInfo.cell = v
      this.push(stepInfo)
    }
    let bestDrop = Infinity
    let end = -1
    let planeDrop = false
    const budget = this.probingExit ? escapeSearchBudget : fullSearchBudget
    let expanded = 0
    while (frontier.size > 0) {
      const state = frontier.cells[0]
      const cost = frontier.costs[0]
      if (frontier.scores[0] >= bestDrop) break
      frontier.removeFirst()
      if (this.best[state] !== cost) continue
      if (settle) seen[state] = epoch + 1
      const exited = state >= cells
      const u = exited ? state - cells + landing : state
      if (this.tree[u] === this.mark && (!timed || exited)) {
        end = state
        planeDrop = false
        break
      }
      if (++expanded > budget) break
      const count = this.viaCounts[state]
      const travel = this.distances[state]
      const lastDrill = this.lastVia[state]
      const previous = parent[state]
      const previousCell =
        previous >= cells ? previous - cells + landing : previous
      const heading = previous < 0 ? 0 : u - previousCell
      const prepaid =
        mode === "prepaid" && count === 1 && Math.abs(heading) >= area
      stepInfo.from = state
      stepInfo.drills = count
      stepInfo.lastDrill = lastDrill
      const penalty = timed && count !== 1 ? 0.25 : 0
      // The board-edge keepout is at least one pitch, so all eight
      // neighbours of any admitted point are on the same layer.
      for (let i = 0; i < 8; i++) {
        const d = directions[i]
        const v = u + d
        const slot = v * profiles + profile
        const owner = pad[slot]
        if (owner && owner !== id) continue
        const busy = tracks[slot]
        if (strict && busy) continue
        const next = state + d
        // Most neighbours already have a cheaper path. Skip the clearance
        // and heuristic work for dominated steps in the same search state.
        if (seen[next] > epoch) continue
        if (seen[next] === epoch && best[next] <= cost + 1) continue
        const corner = i & 1
        if (corner) {
          const side = i === 1 || i === 7 ? 1 : -1
          const a = pad[(u + side) * profiles + profile]
          const b = pad[(v - side) * profiles + profile]
          if ((a && a !== id) || (b && b !== id)) continue
        }
        const step = corner ? diagonal : 1
        const bend = heading && !prepaid && heading !== d ? bendCost : 0
        const g = f(
          f(f(f(cost + step) + bend) + history[v]) + (busy ? price : 0),
        )
        if (seen[next] === epoch && best[next] <= f(g + penalty)) continue
        stepInfo.cell = v
        stepInfo.cost = f(g + penalty)
        stepInfo.travel = f(travel + step)
        this.push(stepInfo)
      }
      const xy = u % area
      if (net.maxBranchVias !== undefined && count >= net.maxBranchVias)
        continue
      if (exited || !grid.canDrill(xy, id) || (strict && drills[xy])) continue
      if (checkDrills && lastDrill >= 0 && this.tooClose(xy, lastDrill))
        continue
      const viaCost = f(
        f(cost + history[cells + xy]) + (drills[xy] ? f(price * 6) : 0),
      )
      // A pour cutout removes the plane contact, but still permits a
      // through via to reach a connected branch on another signal layer.
      if (plane && (!strict || !grid.noPlane[xy])) {
        if (f(viaCost + 5) < bestDrop) {
          bestDrop = f(viaCost + 5)
          end = state
          planeDrop = true
        }
        continue
      }
      if (!heading && !grid.board.allowViaInPad) continue
      if (Math.abs(heading) > columns + 1) continue
      stepInfo.drills = count + 1
      stepInfo.lastDrill = xy
      let drillCost =
        viaCost + (strict ? this.drillCost : this.negotiatedDrillCost)
      if (mode === "prepaid" && count === 0) drillCost += bendCost
      for (const offset of layers) {
        const v = offset + xy
        if (v === u || (timed && count === 1 && v !== landing + xy)) continue
        if (
          !count &&
          net.carrierLayer !== undefined &&
          v !== net.carrierLayer * area + xy
        )
          continue
        const destination = timed && count === 1 ? cells + xy : v
        if (seen[destination] === epoch && best[destination] <= drillCost)
          continue
        const slot = v * profiles + profile
        const owner = pad[slot]
        if (owner && owner !== id) continue
        const g = drillCost + history[v] + (tracks[slot] ? price : 0)
        // A timed path returns to its launch layer. Budget both spans
        // before entering a carrier that might exhaust its length window.
        stepInfo.travel = travel
        if (timed && count === 0)
          stepInfo.travel += (2 * grid.viaTravel(u, v)) / grid.pitch
        stepInfo.cell = v
        stepInfo.cost = f(g)
        this.push(stepInfo)
      }
    }
    this.expanded += expanded
    if (end >= 0) return { pin, path: this.trace(end), planeDrop }
  }
}
