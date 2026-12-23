import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("overlapping skew groups follow the nearer reference in either direction", () => {
  for (const reverse of [false, true]) {
    const problem = makeBoard()
    const { board, timing } = problem
    board.layers = ["top", "inner1", "inner2", "bottom"]
    board.layerDepths = { top: 0, inner1: 0.1, inner2: 0.2, bottom: 1.5 }
    board.nets.push({
      key: "data",
      pins: [contact("A", [-3, 0]), contact("B", [3, 0])],
      width: 0.12,
    })
    const far = { start: { x: -3, y: 2 }, end: { x: 3, y: 2 }, layer: "inner1" }
    const near = {
      start: { x: 3, y: 1 },
      end: { x: -3, y: 1 },
      layer: "inner2",
    }
    for (const carrier of [far, near]) {
      timing.push({
        members: ["data"],
        fixedLengths: [6.4],
        fixedCarriers: [carrier],
        skew: 0.5,
      })
    }
    if (reverse) timing.reverse()
    const solver = new NegotiatedRoutingSolver(problem)
    solver.solve()
    const [net] = solver.getOutput()
    const path = net.routes[0].path
    const layers = path.map((q) => Math.floor(q / solver.grid.area))
    expect([...new Set(layers)]).toEqual([0, 2])
  }
})
