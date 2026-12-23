import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a trace-permitted keepout excludes the full annulus on a through drill", () => {
  const problem = makeBoard()
  const { board } = problem
  const pins = [contact("a", [-1, 0]), contact("b", [1, 0])]
  board.nets.push({ key: "signal", width: 0.12, pins })
  board.obstacles.push({
    x: 0,
    y: 0,
    width: 0.6,
    height: 0.6,
    angle: 0,
    round: false,
    layers: ["bottom"],
    viaExclusion: true,
  })
  const grid = prepareGrid(problem)
  const id = grid.nets.get("signal")!.id
  const center = grid.index({ x: 0, y: 0 })
  expect(grid.pad[center + grid.area]).toBe(0)
  expect(grid.canDrill(center, id)).toBe(false)
  expect(grid.canDrill(center + 5, id)).toBe(false)
  expect(grid.canDrill(center + 6, id)).toBe(true)
})
