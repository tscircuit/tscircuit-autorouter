import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("a tuned diagonal launch leaves room between bends at an off-grid pad", () => {
  const problem = makeBoard()
  const { board } = problem
  board.anchor.y = -0.000001
  board.pitch = 0.05
  board.clearance = 0.089
  const pins = [contact("A", [-1.5, -1.5]), contact("B", [1.5, 1.5])]
  board.nets.push({ key: "data", width: 0.12, pins })
  for (const { x, y } of pins) {
    board.obstacles.push({
      x,
      y,
      width: 1,
      height: 1,
      round: false,
      layers: ["bottom"],
      angle: 0,
    })
  }
  const target = 3 * Math.SQRT2 + 2
  const skew = 0.3
  problem.timing.push({ members: ["data"], fixedLengths: [target], skew })

  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const { grid } = solver
  const [net] = solver.getOutput()
  const { length, vias } = measure(net, grid)
  expect(vias).toBe(2)
  expect(Math.abs(length - target)).toBeLessThanOrEqual(skew)

  const { path } = net.routes[0]
  const turns = path.filter(
    (cell, i) =>
      i === 0 ||
      i === path.length - 1 ||
      cell - path[i - 1] !== path[i + 1] - cell,
  )
  for (let i = 1; i < turns.length; i++) {
    if (turns[i] >= grid.area || turns[i - 1] >= grid.area) continue
    const a = grid.point(turns[i - 1])
    const b = grid.point(turns[i])
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeGreaterThan(net.width)
  }
})
