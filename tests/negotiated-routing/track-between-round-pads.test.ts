import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a track fits between two balls of a 0.5 mm BGA", () => {
  const problem = makeBoard()
  const { board } = problem
  board.pitch = 0.05
  board.clearance = 0.089
  board.nets = [{ key: "A", width: 0.089, pins: [contact("a", [0, -2])] }]
  // The gap is 0.27 mm wide. The track needs 0.267 mm of it.
  board.obstacles = [-0.25, 0.25].map((x) => ({
    x,
    y: 0,
    width: 0.23,
    height: 0.23,
    angle: 0,
    round: true,
    surfacePad: true,
    layers: ["top"],
  }))
  const middle = { x: 0, y: 0 }
  const grid = prepareGrid(problem)
  expect(grid.pad[grid.index(middle)]).toBe(0)

  // This gap is 0.001 mm too narrow, but only halfway between two cells.
  for (const ball of board.obstacles) {
    ball.x = Math.sign(ball.x) * 0.248
    ball.y = 0.025
  }
  const shifted = prepareGrid(problem)
  expect(shifted.pad[shifted.index(middle)]).toBe(-1)
})
