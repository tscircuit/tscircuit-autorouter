import { expect, test } from "bun:test"
import { GridSearch } from "../../lib/solvers/NegotiatedRoutingSolver/GridSearch"
import { RoutingGrid } from "../../lib/solvers/NegotiatedRoutingSolver/RoutingGrid"
import { spreadMatchedTraces } from "../../lib/solvers/NegotiatedRoutingSolver/matchLengths"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { contact, makeBoard } from "./board"

test("move a matched bend away from a close parallel trace without moving either via", () => {
  const { board } = makeBoard()
  board.nets.push(
    {
      key: "data",
      width: 0.12,
      pins: [contact("A", [-3, 0]), contact("B", [3, 0.6])],
    },
    {
      key: "neighbor",
      width: 0.12,
      pins: [
        { ...contact("C", [-1, -0.3]), layers: ["bottom"] },
        { ...contact("D", [0, -0.3]), layers: ["bottom"] },
      ],
    },
  )
  const grid = new RoutingGrid(board)
  const [data, neighbor] = grid.nets.values()
  const { area, columns } = grid
  const left = data.pins[0].cell
  const right = data.pins[1].cell
  const path = [left, left + area]
  for (let i = 1; i <= 30; i++) path.push(left + area + i)
  for (let i = 1; i <= 6; i++) path.push(left + area + 30 + i * (columns + 1))
  for (let i = 23; i >= 0; i--) path.push(right + area - i)
  path.push(right)
  data.routes = [{ pin: 0, path, planeDrop: false }]
  const parallel = Array.from(
    { length: 11 },
    (_, i) => neighbor.pins[0].cell + i,
  )
  neighbor.routes = [{ pin: 0, path: parallel.slice(), planeDrop: false }]
  grid.stamp(data, 1)
  grid.stamp(neighbor, 1)

  const before = measure(data, grid)
  data.timed = true
  spreadMatchedTraces(new GridSearch(grid))

  const after = measure(data, grid)
  expect(after.bends).toBe(before.bends)
  expect(after.length).toBeCloseTo(before.length, 9)
  expect(after.vias).toBe(2)
  expect(path.slice(0, 2)).toEqual([left, left + area])
  expect(path.slice(-2)).toEqual([right + area, right])
  // Check the separation in board units across the full parallel span.
  const facing = path
    .map((cell) => grid.point(cell))
    .filter(({ x }) => x >= -1 && x <= 0)
  expect(facing.length).toBeGreaterThan(0)
  for (const { y } of facing) expect(y + 0.3).toBeGreaterThan(3 * data.width)
  expect(neighbor.routes[0].path).toEqual(parallel)
})
