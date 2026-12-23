import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("a short channel can use a roomier path for tuning without extra vias", () => {
  const problem = makeBoard()
  const { board } = problem
  board.nets.push({
    key: "data",
    pins: [contact("A", [-3.5, 0]), contact("B", [3.5, 0])],
    width: 0.12,
  })
  for (const y of [-0.48, 0.48]) {
    board.obstacles.push({
      x: 0,
      y,
      width: 7,
      height: 0.2,
      round: false,
      angle: 0,
      layers: board.layers,
    })
  }
  const target = 10
  const skew = 0.25
  problem.timing.push({ members: ["data"], fixedLengths: [target], skew })

  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [net] = solver.getOutput()
  const { length, vias } = measure(net, solver.grid)
  expect(vias).toBe(2)
  expect(Math.abs(target - length)).toBeLessThanOrEqual(skew)
})
