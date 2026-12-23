import { BaseSolver } from "../BaseSolver"
import { GridSearch } from "./GridSearch"
import { RoutingGrid } from "./RoutingGrid"
import { matchLengths, spreadMatchedTraces } from "./matchLengths"
import { negotiate } from "./negotiate"
import { refine, shortenTrees, type TimingWindow } from "./refine"
import type { Board, LengthGroup, Net } from "./types"

export interface RoutingProblem {
  board: Board
  timing: LengthGroup[]
  joined: { net: string; pin: number }[]
  maxRounds?: number
}

export function prepareGrid({ board, joined }: RoutingProblem): RoutingGrid {
  const grid = new RoutingGrid(board)
  for (const contact of joined) {
    const pin = grid.nets.get(contact.net)?.pins[contact.pin]
    if (!pin) throw Error("Reserved conductor has no matching terminal")
    pin.joined = true
  }
  return grid
}

function getWindows(groups: LengthGroup[], grid: RoutingGrid): TimingWindow[] {
  return groups.map((group) => {
    const { skew, fixedLengths, members, fixedCarriers, minLength, maxLength } =
      group
    const shortest = Math.min(...fixedLengths)
    const longest = Math.max(0, ...fixedLengths)
    const guard = Math.min(grid.widths[0] + grid.board.clearance, skew / 2)
    const nets = members.map((key) => {
      const net = grid.nets.get(key)
      if (
        !net ||
        net.plane ||
        net.pins.length !== 2 ||
        net.pins.some((p) => p.plated || p.joined) ||
        net.pins[0].layers[0] !== net.pins[1].layers[0]
      ) {
        throw Error("A matched path needs two uncommitted same-layer terminals")
      }
      net.timed = true
      net.limit = Math.min(
        net.limit,
        shortest + skew - guard,
        maxLength ?? Infinity,
      )
      return net
    })
    return {
      skew,
      nets,
      shortest,
      longest,
      fixedCarriers,
      minimum: minLength,
      maximum: maxLength,
    }
  })
}

export class NegotiatedRoutingSolver extends BaseSolver {
  readonly grid: RoutingGrid
  private readonly steps: Generator<void>

  constructor(private readonly problem: RoutingProblem) {
    super()
    this.grid = prepareGrid(problem)
    this.MAX_ITERATIONS =
      (this.grid.nets.size + 1) * ((problem.maxRounds ?? 200) + 3)
    this.steps = this.route()
  }

  getConstructorParams(): [RoutingProblem] {
    return [this.problem]
  }

  private *route(): Generator<void> {
    const windows = getWindows(this.problem.timing, this.grid)
    const search = new GridSearch(this.grid, windows)
    for (const report of negotiate(search)) {
      if (report) {
        this.stats = report
        if (report.missing === 0 && report.conflicts === 0) break
        if (report.round + 1 >= (this.problem.maxRounds ?? 200)) {
          throw Error(
            `Routing exhausted with ${report.missing} opens and ${report.conflicts} contested branches`,
          )
        }
      }
      yield
    }
    yield* refine(search, windows)
    yield* matchLengths(search, windows)
    yield* shortenTrees(search)
    spreadMatchedTraces(search)
    // Tuning can change both the path and its pair of drills. Only publish
    // a plan after rechecking the final footprints against every other net.
    for (const net of this.grid.nets.values()) {
      this.grid.stamp(net, -1)
      this.checkFootprint(net)
      this.grid.stamp(net, 1)
    }
  }

  private checkFootprint(net: Net): void {
    const { area, cells, drills, tracks, widths, pad } = this.grid
    for (const branch of net.routes) {
      for (const q of this.grid.occupied(branch)) {
        if (q >= cells) {
          if (drills[q % area] || !this.grid.canDrill(q % area, net.id)) {
            throw Error("Insufficient drill clearance")
          }
          continue
        }
        const slot = q * widths.length + net.profile
        if (tracks[slot] || (pad[slot] && pad[slot] !== net.id)) {
          throw Error("Insufficient track clearance")
        }
      }
    }
  }

  _step(): void {
    if (this.steps.next().done) this.solved = true
  }

  getOutput(): Net[] {
    if (!this.solved) throw Error("Routing is incomplete")
    return [...this.grid.nets.values()]
  }
}
