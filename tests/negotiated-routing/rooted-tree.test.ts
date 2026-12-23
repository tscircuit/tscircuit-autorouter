import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("the requested protection tap starts the tree regardless of pin order", () => {
  const problem = makeBoard()
  const pins = [
    contact("source", [-3, 0]),
    contact("tap", [1, 0]),
    contact("connector", [2, 0]),
  ]
  const net = { key: "data", width: 0.14, rootPortId: "tap", pins }
  problem.board.nets.push(net)
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [tree] = solver.getOutput()
  expect(tree.routes.map((branch) => branch.pin)).toEqual([2, 0])
  expect(tree.routes[0].path.at(-1)).toBe(tree.pins[1].cell)
  net.rootPortId = "missing"
  expect(() => new NegotiatedRoutingSolver(problem)).toThrow(
    "routing tree root",
  )
})
