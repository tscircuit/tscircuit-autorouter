import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("the opposite face can block a drill after centering it on its pad", () => {
  const input = makeBoard()
  const { board } = input
  board.pitch = 0.05
  board.allowViaInPad = true
  board.viaDiameter = 0.25
  board.viaClearance = 0.15
  const pad = contact("P1", [0.02, 0])
  board.nets = [{ key: "P", width: 0.1, pins: [pad] }]
  const land = {
    ...pad,
    width: 0.25,
    height: 0.25,
    angle: 0,
    round: true,
    surfacePad: true,
    owner: "P",
  }
  board.obstacles = [land]
  const grid = prepareGrid(input)
  const cell = grid.index(pad)
  const owner = grid.nets.get("P")!.id
  expect(grid.canDrill(cell, owner)).toBe(true)
  // Nominal gap at x=0 is 0.15 mm. The physical drill would leave 0.13 mm.
  grid.addObstacle({ ...land, x: 0.4, layers: ["bottom"], owner: "N" })
  expect(grid.canDrill(cell, owner)).toBe(false)
})
