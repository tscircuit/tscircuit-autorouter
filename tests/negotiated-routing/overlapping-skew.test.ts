import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("two different references can share a feasible tuning interval", () => {
  const problem = makeBoard()
  problem.board.nets.push({
    key: "data",
    width: 0.12,
    pins: [contact("A", [-3, 0]), contact("B", [3, 0])],
  })
  for (const reference of [6.3, 6.9]) {
    problem.timing.push({
      members: ["data"],
      fixedLengths: [reference],
      skew: 0.5,
    })
  }
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [net] = solver.getOutput()
  const { length } = measure(net, solver.grid)
  expect(length).toBeGreaterThanOrEqual(6.4)
  expect(length).toBeLessThanOrEqual(6.8)
})
