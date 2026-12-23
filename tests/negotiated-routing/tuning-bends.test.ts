import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("a short length correction can use four bends without a vertical rise", () => {
  const problem = makeBoard()
  problem.board.nets.push({
    key: "data",
    width: 0.12,
    pins: [contact("A", [-3.5, 0]), contact("B", [3.5, 0])],
  })
  const target = 8
  const skew = 0.25
  problem.timing.push({ members: ["data"], fixedLengths: [target], skew })

  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [net] = solver.getOutput()
  const { length, vias, bends } = measure(net, solver.grid)
  expect(Math.abs(length - target)).toBeLessThanOrEqual(skew)
  expect(vias).toBe(2)
  expect(bends).toBeLessThanOrEqual(4)
})
