import { expect, test } from "bun:test"
import { makeBoard } from "./board"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { measure } from "../../lib/solvers/NegotiatedRoutingSolver/refine"
import { leadFolds } from "../../lib/solvers/NegotiatedRoutingSolver/leadFolds"

function checkFold({
  pitch,
  x,
  y,
}: {
  pitch: number
  x: number
  y: number
}): void {
  const problem = makeBoard()
  problem.board.pitch = pitch
  const pins = [0, 1.6, 3].map((f, i) => ({
    id: String(i),
    x: f * x,
    y: f * y,
    layers: ["top"],
  }))
  problem.board.nets.push({ key: "signal", width: 0.11, pins })
  const grid = prepareGrid(problem)
  const net = grid.nets.get("signal")!
  const [start, tap, source] = net.pins.map((p) => p.cell)
  const step = x + y * grid.columns
  const straight = Array.from(
    { length: Math.round(1.6 / pitch) + 1 },
    (_, i) => start + i * step,
  )
  const via = tap + grid.area
  const stem = { pin: 0, path: [...straight, via], planeDrop: false }
  const trunk = { pin: 2, path: [source, source + grid.area], planeDrop: false }
  net.routes = [stem, trunk]
  const original = measure(net, grid)
  const input = { grid, net, extraMm: 1.2, rangeMm: 0.45 }
  const result = leadFolds(input).next().value
  if (!result) throw Error("Expected a legal fold")
  const added = measure(result, grid).length - original.length
  expect(added).toBeGreaterThanOrEqual(input.extraMm - 1e-6)
  expect(added).toBeLessThanOrEqual(input.extraMm + input.rangeMm + 1e-6)
  expect(result.routes[0].path[0]).toBe(start)
  expect(result.routes[0].path.slice(-2)).toEqual([tap, via])
  expect(result.routes[1]).toBe(trunk)
  expect(net.routes[0]).toBe(stem)
  grid.tracks.fill(1)
  expect(leadFolds(input).next().done).toBe(true)
}

test("a legal fold keeps the original terminals and barrel in any orientation and refuses blocked copper", () => {
  for (const pitch of [0.05, 0.08, 0.1]) {
    for (const [x, y] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ])
      checkFold({ pitch, x, y })
  }
})
