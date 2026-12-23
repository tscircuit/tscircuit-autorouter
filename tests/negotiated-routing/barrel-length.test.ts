import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("length matching includes both used spans of a through barrel", () => {
  const problem = makeBoard()
  const { board } = problem
  board.layers = ["top", "inner2", "bottom"]
  board.layerDepths = { top: 0.02, inner2: 0.22, bottom: 1.52 }
  for (const [key, y] of [
    ["inner2", -2],
    ["bottom", 2],
  ] as const) {
    board.nets.push({
      key,
      allowedLayers: ["top", key],
      width: 0.12,
      pins: [contact(key + "A", [-3, y]), contact(key + "B", [3, y])],
    })
  }
  problem.timing.push({
    members: ["inner2", "bottom"],
    fixedLengths: [],
    skew: 0.2,
  })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const lengths = solver.getOutput().map((net) => {
    const { grid } = solver
    const cost = measure(net, grid)
    const { path } = net.routes[0]
    let planar = 0
    for (let i = 1; i < path.length; i++) {
      const a = grid.point(path[i - 1])
      const b = grid.point(path[i])
      planar += Math.hypot(a.x - b.x, a.y - b.y)
    }
    expect(cost.vias).toBe(2)
    const span = board.layerDepths![net.key] - board.layerDepths!.top
    expect(cost.length - planar).toBeCloseTo(2 * span, 6)
    return cost.length
  })
  expect(Math.abs(lengths[0] - lengths[1])).toBeLessThanOrEqual(0.2)
})
