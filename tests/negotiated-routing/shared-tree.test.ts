import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a power tree takes the nearest tap and reuses existing copper", () => {
  const problem = makeBoard()
  problem.board.nets.push({
    key: "supply",
    width: 0.2,
    pins: [
      contact("left", [-3, 0]),
      contact("far", [3, 0]),
      contact("right", [1, 0]),
      contact("near", [-1, 0]),
      contact("tap", [0, 2]),
    ],
  })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [tree] = solver.getOutput()
  expect(tree.routes.map((branch) => branch.pin)).toEqual([3, 2, 1, 4])
  const tap = tree.routes.at(-1)!
  expect(solver.grid.point(tap.path.at(-1)!)).toEqual({ x: 0, y: 0 })
  expect(
    tree.routes.reduce((sum, branch) => sum + branch.path.length - 1, 0),
  ).toBe(80)
})
