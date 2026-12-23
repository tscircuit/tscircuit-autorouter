import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("scaling a matched route preserves its bend count and relative skew", () => {
  const turns = new Set<number>()
  const lengths: number[] = []
  for (const scale of [0.5, 1, 2]) {
    const problem = makeBoard()
    const { board } = problem
    for (const point of board.outline) {
      point.x *= scale
      point.y *= scale
    }
    board.pitch = 0.05 * scale
    board.viaDiameter *= scale
    board.clearance *= scale
    board.edgeClearance *= scale
    board.holeClearance *= scale
    board.nets.push({
      key: "data",
      width: 0.12 * scale,
      pins: [contact("A", [-3 * scale, 0]), contact("B", [3 * scale, 0])],
    })
    const target = 8 * scale
    const skew = 0.25 * scale
    problem.timing.push({ members: ["data"], fixedLengths: [target], skew })
    const solver = new NegotiatedRoutingSolver(problem)
    solver.solve()
    const { length, vias, bends } = measure(solver.getOutput()[0], solver.grid)
    expect(Math.abs(length - target)).toBeLessThanOrEqual(skew)
    expect(vias).toBe(2)
    turns.add(bends)
    lengths.push(length / scale)
  }
  expect(turns.size).toBe(1)
  expect(Math.max(...lengths)).toBeCloseTo(Math.min(...lengths), 6)
})
