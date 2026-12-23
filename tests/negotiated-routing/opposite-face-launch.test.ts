import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("aligned pads on opposite faces can share one filled through via", () => {
  const problem = makeBoard()
  const { board } = problem
  board.allowViaInPad = true
  const top = contact("a", [0, 0])
  const bottom = { ...top, id: "b", layers: ["bottom"] }
  const pins = [top, bottom]
  board.nets.push({ key: "data", width: 0.12, pins })
  for (const pin of pins) {
    board.obstacles.push({
      ...pin,
      width: 0.5,
      height: 0.5,
      round: true,
      angle: 0,
      surfacePad: true,
      owner: "data",
    })
  }
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [branch] = solver.getOutput()[0].routes
  const grid = solver.grid
  const center = grid.index(top)
  expect(branch.path.toSorted((a, b) => a - b)).toEqual([
    center,
    center + grid.area,
  ])
})
