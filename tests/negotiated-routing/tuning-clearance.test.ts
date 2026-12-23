import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("slide a tuning bend out of a narrow channel without losing length match", () => {
  const problem = makeBoard()
  const width = 0.12
  problem.board.nets.push({
    key: "data",
    width,
    pins: [contact("A", [-3, 0]), contact("B", [3, 0])],
  })
  for (const y of [-0.5, 0.5]) {
    problem.board.nets.push({
      key: "neighbor" + y,
      width,
      pins: [contact("left" + y, [-0.6, y]), contact("right" + y, [0.6, y])],
    })
  }
  const target = 6.55
  const skew = 0.2
  problem.timing.push({ members: ["data"], skew, fixedLengths: [target] })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [data] = solver.getOutput()
  const { length, vias } = measure(data, solver.grid)
  expect(Math.abs(target - length)).toBeLessThanOrEqual(skew)
  expect(vias).toBe(2)

  // There is space for the extra copper outside the parallel section.
  const inChannel = data.routes[0].path
    .map((cell) => solver.grid.point(cell))
    .filter((point) => Math.abs(point.x) <= 0.6)
  expect(inChannel.length).toBeGreaterThan(0)
  expect(Math.max(...inChannel.map((p) => Math.abs(p.y)))).toBeCloseTo(0)
})
