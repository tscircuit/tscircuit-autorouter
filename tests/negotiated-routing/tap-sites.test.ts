import { expect, test } from "bun:test"
import { makeBoard } from "./board"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { tappedBranch } from "../../lib/solvers/NegotiatedRoutingSolver/tapSites"

test("only an unlocked three-terminal signal sharing a tap barrel is eligible", () => {
  const problem = makeBoard()
  problem.board.layers = ["top", "inner1", "bottom"]
  const pins = [-1, 0, 1].map((x, i) => ({
    x,
    y: 0,
    id: String(i),
    layers: [i === 0 ? "bottom" : "top"],
  }))
  problem.board.nets.push({ key: "signal", width: 0.12, pins, rootPortId: "1" })
  const grid = prepareGrid(problem)
  const net = grid.nets.get("signal")!
  const { area } = grid
  const [launch, tap, end] = net.pins.map((pin) => pin.cell)
  const lead = { pin: 0, path: [launch, tap + 2 * area, tap], planeDrop: false }
  const trunk = {
    pin: 2,
    path: [end, end + area, tap + area],
    planeDrop: false,
  }
  net.routes = [lead, trunk]
  expect(tappedBranch({ net, area })?.lead).toBe(lead)
  expect(tappedBranch({ net: { ...net, timed: true }, area })).toBeUndefined()
  expect(
    tappedBranch({ net: { ...net, rootPortId: undefined }, area }),
  ).toBeUndefined()
  const original = trunk.path
  trunk.path = [end, end + area, tap + area + 1]
  expect(tappedBranch({ net, area })).toBeUndefined()
  trunk.path = [end, end + 2 * area, ...original]
  expect(tappedBranch({ net, area })).toBeUndefined()
})
