import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("matched signals negotiate and tune on their own carrier layers", () => {
  const problem = makeBoard()
  problem.board.layers = ["top", "inner2", "inner3", "bottom"]
  const carriers = ["bottom", "inner2"]
  for (const [i, layer] of carriers.entries()) {
    problem.board.nets.push({
      key: layer,
      width: 0.12,
      pins: [contact("a" + i, [-3, i]), contact("b" + i, [3 - i, i])],
      allowedLayers: ["top", layer],
    })
  }
  problem.timing.push({ members: carriers, skew: 0.2, fixedLengths: [] })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const { area } = solver.grid
  for (const net of solver.getOutput()) {
    const layers = net.routes[0].path.map(
      (cell) => problem.board.layers[Math.floor(cell / area)],
    )
    expect([...new Set(layers)]).toEqual(["top", net.key])
  }
})
