import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a filled via needs a full owning pad and clearance on the opposite face", () => {
  const problem = makeBoard()
  const { board } = problem
  board.nets.push({ key: "data", width: 0.12, pins: [contact("a", [0, 0])] })
  const pad = {
    owner: "data",
    surfacePad: true,
    round: true,
    angle: 0,
    x: 0,
    y: 0,
    width: 0.5,
    height: 0.5,
    layers: ["top"],
  }
  board.obstacles.push(pad)
  const disabled = prepareGrid(problem)
  const cell = disabled.index(pad)
  const id = disabled.nets.get("data")!.id
  expect(disabled.hasPadLaunches).toBe(false)
  expect(disabled.canDrill(cell, id)).toBe(false)
  board.allowViaInPad = true
  const enabled = prepareGrid(problem)
  expect(enabled.hasPadLaunches).toBe(true)
  expect(enabled.canDrill(cell, id)).toBe(true)
  expect(enabled.canDrill(cell, id + 1)).toBe(false)
  expect(enabled.canDrill(cell + 1, id)).toBe(false)
  board.obstacles.push({ ...pad, owner: undefined, layers: ["bottom"] })
  const blocked = prepareGrid(problem)
  expect(blocked.hasPadLaunches).toBe(false)
  expect(blocked.canDrill(cell, id)).toBe(false)
  board.obstacles.pop()
  pad.width = 0.39
  expect(prepareGrid(problem).canDrill(cell, id)).toBe(false)
})
