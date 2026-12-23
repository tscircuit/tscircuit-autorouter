import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a surface barrier needs permission for both entry and exit vias", () => {
  const problem = makeBoard()
  problem.maxRounds = 2
  const net = {
    key: "data",
    width: 0.14,
    pins: [contact("A", [-2, 0]), contact("B", [2, 0])],
    maxBranchVias: 2,
  }
  problem.board.nets.push(net)
  problem.board.obstacles.push({
    x: 0,
    y: 0,
    width: 1,
    height: 8,
    angle: 0,
    round: false,
    layers: ["top"],
  })
  const solver = new NegotiatedRoutingSolver(problem)
  solver.solve()
  const [tree] = solver.getOutput()
  const occupied = solver.grid.occupied(tree.routes[0])
  expect(occupied.filter((cell) => cell >= solver.grid.cells)).toHaveLength(2)

  for (const limit of [0, 1]) {
    net.maxBranchVias = limit
    const blocked = new NegotiatedRoutingSolver(problem)
    expect(() => blocked.solve()).toThrow("1 opens")
    expect(() => blocked.getOutput()).toThrow("incomplete")
  }
  net.maxBranchVias = 0.5
  expect(() => new NegotiatedRoutingSolver(problem)).toThrow("branch via limit")
})
