import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a round pad past the board edge only blocks what its copper needs", () => {
  const problem = makeBoard()
  const { board } = problem
  board.nets = [
    { key: "NARROW", width: 0.1, pins: [contact("a", [0, 0])] },
    { key: "WIDE", width: 0.8, pins: [contact("b", [0, 2])] },
  ]
  board.obstacles = [
    {
      x: -5.06,
      y: 0,
      width: 1,
      height: 1,
      angle: 0,
      round: true,
      layers: ["top"],
    },
  ]
  const grid = prepareGrid(problem)
  // The narrow track needs 0.17 mm to the pad, which ends at -4.56 mm.
  const cell = grid.index({ x: -4.3, y: 0 })
  expect(grid.pad[cell * grid.widths.length]).toBe(0)
})
