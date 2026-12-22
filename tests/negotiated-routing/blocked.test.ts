import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a wall through all layers cannot produce successful partial output", () => {
  const problem = makeBoard()
  problem.maxRounds = 2
  problem.board.nets = [
    {
      key: "data",
      width: 0.14,
      pins: [contact("A", [-2, 0]), contact("B", [2, 0])],
    },
  ]
  problem.board.obstacles = [
    {
      x: 0,
      y: 0,
      width: 1,
      height: 8,
      angle: 0,
      round: false,
      layers: ["top", "bottom"],
    },
  ]
  const solver = new NegotiatedRoutingSolver(problem)
  expect(() => solver.solve()).toThrow("1 opens")
  expect(solver.failed).toBe(true)
  expect(() => solver.getOutput()).toThrow("incomplete")
})
