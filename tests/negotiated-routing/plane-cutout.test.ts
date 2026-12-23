import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a ground trace can change layers inside a cutout and land beyond it", () => {
  const problem = makeBoard()
  problem.board.nets = [
    {
      key: "ground",
      plane: "inner1",
      width: 0.15,
      pins: [contact("ground", [0, 0])],
    },
  ]
  // Walls on the top layer enclose the pad. The bottom layer can reach
  // ground copper beyond the cutout.
  const wall = { angle: 0, round: false, layers: ["top"] }
  problem.board.obstacles = [
    { ...wall, x: -1, y: 0, width: 0.2, height: 2 },
    { ...wall, x: 1, y: 0, width: 0.2, height: 2 },
    { ...wall, x: 0, y: -1, width: 2, height: 0.2 },
    { ...wall, x: 0, y: 1, width: 2, height: 0.2 },
    {
      x: 0,
      y: 0,
      width: 3,
      height: 3,
      angle: 0,
      round: false,
      layers: ["inner1"],
      pourExclusion: true,
    },
  ]

  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()

  const [branch] = solver.getOutput()[0].routes
  const last = branch.path.at(-1)!
  const drop = solver.grid.point(last)
  expect(branch.planeDrop).toBe(true)
  expect(Math.floor(last / solver.grid.area)).toBe(1)
  expect(Math.max(Math.abs(drop.x), Math.abs(drop.y))).toBeGreaterThanOrEqual(
    1.5 + problem.board.clearance + problem.board.viaDiameter / 2 - 1e-7,
  )
})
