import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("length tuning leaves a straight launch clear of each via annulus", () => {
  const problem = makeBoard()
  const { board } = problem
  board.pitch = 0.05
  board.clearance = 0.089
  board.nets.push({
    key: "data",
    width: 0.12,
    pins: [contact("A", [-1, 0]), contact("B", [1, 0])],
  })
  const target = 3.5
  const skew = 0.25
  problem.timing.push({ members: ["data"], skew, fixedLengths: [target] })

  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [net] = solver.getOutput()
  const { grid } = solver
  const { length, vias } = measure(net, grid)
  expect(Math.abs(target - length)).toBeLessThanOrEqual(skew)
  expect(vias).toBe(2)

  const radius = board.viaDiameter / 2 + net.width / 2 + board.clearance
  const { path } = net.routes[0]
  for (let i = 1; i < path.length; i++) {
    if (Math.abs(path[i] - path[i - 1]) < grid.area) continue
    const via = grid.point(path[i])
    const direction = path[i - 2] - path[i - 1]
    let end = i - 2
    while (end > 0 && path[end - 1] - path[end] === direction) end--
    const bend = grid.point(path[end])
    expect(Math.hypot(bend.x - via.x, bend.y - via.y)).toBeGreaterThanOrEqual(
      radius,
    )
  }
})
