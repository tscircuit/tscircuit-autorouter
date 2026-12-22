import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("drop from a mask-covered terminal reaches the actual inner plane", () => {
  const problem = makeBoard()
  problem.board.nets = [
    {
      key: "vss",
      plane: "inner1",
      width: 0.15,
      pins: [contact("earth", [1, 1])],
    },
  ]
  problem.board.obstacles = [
    {
      x: 1,
      y: 1,
      width: 1,
      height: 1,
      angle: 0,
      round: true,
      layers: ["inner1"],
      pourExclusion: true,
    },
  ]
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [branch] = solver.getOutput()[0].routes
  expect(branch.planeDrop).toBe(true)
  const p = solver.grid.point(branch.path.at(-1)!)
  expect(Math.hypot(p.x - 1, p.y - 1)).toBeGreaterThanOrEqual(0.82 - 1e-7)
})
