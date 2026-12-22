import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("a terminal outside the grid cannot wrap onto a different row", () => {
  const problem = makeBoard()
  problem.board.nets = [
    {
      key: "signal",
      width: 0.14,
      pins: [contact("A", [0, 0]), contact("B", [12, 0])],
    },
  ]
  expect(() => new NegotiatedRoutingSolver(problem)).toThrow(
    "Terminal outside routing domain",
  )
})
