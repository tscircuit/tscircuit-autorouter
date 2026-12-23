import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a thick core separates peer-matched carriers from tightly referenced runs", () => {
  for (const reverse of [false, true]) {
    const problem = makeBoard()
    const { board, timing } = problem
    board.layers = ["top", "inner1", "inner2", "bottom"]
    board.layerDepths = { top: 0, inner1: 0.2, inner2: 1.3, bottom: 1.5 }
    if (reverse) board.layers.reverse()

    for (const [i, key] of ["data", "addr", "ctrl"].entries()) {
      const y = 2 * (i - 1)
      const pins = [contact(key + "A", [-3, y]), contact(key + "B", [3, y])]
      for (const pin of pins) pin.layers = [board.layers[0]]
      board.nets.push({ key, pins, width: 0.12 })
    }
    timing.push(
      { members: ["data"], fixedLengths: [6.4], skew: 0.5 },
      { members: ["addr", "ctrl"], fixedLengths: [8.6], skew: 2 },
      { members: ["addr", "ctrl"], fixedLengths: [], skew: 0.5 },
    )
    const solver = new NegotiatedRoutingSolver(problem)
    solver.solve()
    for (const net of solver.getOutput()) {
      const path = net.routes[0].path
      const layers = path.map((cell) => Math.floor(cell / solver.grid.area))
      if (net.key === "data") expect(Math.max(...layers)).toBe(1)
      else expect(Math.max(...layers)).toBeGreaterThan(1)
    }
  }
})
