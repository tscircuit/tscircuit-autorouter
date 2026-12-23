import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("an axial step cannot clip a rotated pad between grid points", () => {
  const problem = makeBoard()
  const { board } = problem
  board.traceToPadClearance = 0.15
  board.nets.push({ key: "clk", width: 0.1, pins: [contact("a", [-2, 0])] })
  // A 0.2 mm centerline clearance is needed. At either grid point
  // the corner is 0.202 mm away, but at the midpoint it is 0.196.
  board.obstacles.push({
    x: 0.05,
    y: 0.196 + Math.SQRT2 / 2,
    width: 1,
    height: 1,
    angle: 45,
    round: false,
    surfacePad: true,
    layers: ["top"],
  })
  const grid = prepareGrid(problem)
  expect(grid.pad[grid.index({ x: 0, y: 0 })]).toBe(-1)
  expect(grid.pad[grid.index({ x: 0.1, y: 0 })]).toBe(-1)
  expect(grid.pad[grid.index({ x: 0, y: -0.1 })]).toBe(0)
})
