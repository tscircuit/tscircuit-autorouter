import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a blocked depth preference still permits the other legal carrier", () => {
  const problem = makeBoard()
  const { board } = problem
  board.layers = ["top", "inner1", "bottom"]
  board.layerDepths = { top: 0, inner1: 0.2, bottom: 1.4 }
  board.nets.push({
    key: "data",
    pins: [contact("A", [-3, 0]), contact("B", [3, 0])],
    width: 0.12,
  })
  board.obstacles.push({
    x: 0,
    y: 0,
    width: 1,
    height: 8,
    round: false,
    angle: 0,
    layers: ["top", "inner1"],
  })
  problem.timing.push({ members: ["data"], fixedLengths: [8.8], skew: 0.5 })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [net] = solver.getOutput()
  const layers = net.routes[0].path.map((q) => Math.floor(q / solver.grid.area))
  expect([...new Set(layers)]).toEqual([0, 2])
})
