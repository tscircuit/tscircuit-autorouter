import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("equally short siblings must still meet an absolute length window", () => {
  const problem = makeBoard()
  const members = ["p", "q"]
  for (const [i, key] of members.entries()) {
    const y = i * 3 - 1
    const pins = [contact(key + "a", [-3, y]), contact(key + "b", [3, y])]
    problem.board.nets.push({ key, width: 0.12, pins })
  }
  problem.timing.push({
    members,
    fixedLengths: [],
    skew: 0.35,
    minLength: 7,
    maxLength: 7.4,
  })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  for (const net of solver.getOutput()) {
    const { length } = measure(net, solver.grid)
    expect(length).toBeGreaterThanOrEqual(7)
    expect(length).toBeLessThanOrEqual(7.4)
  }
})
