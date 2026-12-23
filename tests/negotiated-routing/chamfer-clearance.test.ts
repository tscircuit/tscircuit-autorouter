import { expect, test } from "bun:test"
import { GridSearch } from "../../lib/solvers/NegotiatedRoutingSolver/GridSearch"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { bevel } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

function chamferAt(corner: number): number[] {
  const problem = makeBoard()
  const { board } = problem
  board.pitch = 0.05
  board.clearance = 0.089
  board.obstacles.push({
    x: corner + 0.2,
    y: -corner - 0.2,
    width: 0.4,
    height: 0.4,
    layers: ["top"],
    round: false,
    angle: 0,
  })
  board.nets.push({
    key: "data",
    width: 0.121,
    pins: [contact("a", [0.05, 0]), contact("b", [0, -0.05])],
  })
  const grid = prepareGrid(problem)
  const net = grid.nets.get("data")!
  const path = [net.pins[0].cell, grid.index({ x: 0, y: 0 }), net.pins[1].cell]
  net.routes.push({ path, pin: 0, planeDrop: false })
  bevel(net, new GridSearch(grid))
  return path
}

test("a diagonal may clear a pad even when the unused corner cell does not", () => {
  // Both endpoints clear the pad in both layouts. The midpoint of the
  // diagonal needs 0.1495 mm to fit the half-width and clearance.
  expect(chamferAt(0.15)).toHaveLength(2)
  expect(chamferAt(0.129)).toHaveLength(3)
})
