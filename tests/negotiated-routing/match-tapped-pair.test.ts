import { expect, test } from "bun:test"
import { matchTappedPairs } from "../../lib/solvers/NegotiatedRoutingSolver/matchTappedPairs"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import type { RoutingGrid } from "../../lib/solvers/NegotiatedRoutingSolver/RoutingGrid"
import type { Net } from "../../lib/solvers/NegotiatedRoutingSolver/types"
import { contact, makeBoard } from "./board"

function run(a: number, b: number): number[] {
  return Array.from(
    { length: Math.abs(a - b) + 1 },
    (_, i) => a + i * Math.sign(b - a),
  )
}

// The first branch ends on a protection pad. Only the run up to its
// barrel contributes to the signal path from source to connector.
function measurePath(
  net: Net,
  grid: RoutingGrid,
): { lengthMm: number; delayPs: number; tuningPsPerMm: number } {
  const [lead, trunk] = net.routes
  const tap = lead.path.findIndex((cell) => cell < grid.area)
  const branch = { ...lead, path: lead.path.slice(0, tap) }
  const bottom = measure({ ...net, routes: [branch] }, grid).length
  const inner = measure({ ...net, routes: [trunk] }, grid).length
  return {
    lengthMm: bottom + inner,
    delayPs: 5 * bottom + 7 * inner,
    tuningPsPerMm: 7,
  }
}

test("moving the shared tap balances the layers without moving either launch", () => {
  const problem = makeBoard()
  problem.board.layers = ["top", "inner1", "bottom"]
  for (const y of [-1, 1]) {
    problem.board.nets.push({
      key: String(y),
      width: 0.12,
      rootPortId: "tap",
      pins: [
        { ...contact("connector", [2, y]), layers: ["bottom"] },
        contact("tap", [0, y]),
        contact("source", [-3, y]),
      ],
    })
  }
  const grid = prepareGrid(problem)
  const nets = [...grid.nets.values()]
  for (const [index, net] of nets.entries()) {
    const [connector, tap, source] = net.pins.map((pin) => pin.cell)
    const via = tap + index * 8
    net.routes = [
      {
        pin: 0,
        path: [...run(connector, via + 2 * grid.area), ...run(via, tap)],
        planeDrop: false,
      },
      {
        pin: 2,
        path: [source, ...run(source + grid.area, via + grid.area)],
        planeDrop: false,
      },
    ]
    grid.stamp(net, 1)
  }
  const [first, second] = nets.map((net) => measurePath(net, grid))
  expect(first.lengthMm).toBeCloseTo(second.lengthMm)
  expect(Math.abs(first.delayPs - second.delayPs)).toBeCloseTo(1.6)
  matchTappedPairs({
    grid,
    radiusMm: 1,
    pairs: [{ members: ["-1", "1"], tolerancePs: 0.1, lengthTolerance: 0.05 }],
    psPerMm: { top: 5, inner1: 7, bottom: 5 },
    measurePath: (net) => measurePath(net, grid),
  })
  const [a, b] = nets.map((net) => measurePath(net, grid))
  expect(a.lengthMm).toBeCloseTo(b.lengthMm)
  expect(a.delayPs).toBeCloseTo(b.delayPs)
  for (const net of nets) {
    const [lead, trunk] = net.routes
    expect(lead.path[0]).toBe(net.pins[0].cell)
    expect(lead.path.at(-1)).toBe(net.pins[1].cell)
    expect(trunk.path[0]).toBe(net.pins[2].cell)
    expect(trunk.path[1]).toBe(net.pins[2].cell + grid.area)
    grid.stamp(net, -1)
  }
  expect(grid.tracks.some(Boolean)).toBe(false)
  expect(grid.drills.some(Boolean)).toBe(false)
})
