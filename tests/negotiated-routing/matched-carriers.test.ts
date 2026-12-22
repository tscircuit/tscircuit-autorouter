import { expect, test } from "bun:test"
import { NegotiatedRoutingSolver } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("rotated matched carriers stay within budget and clear a fixed barrel", () => {
  for (const angle of [0, 90, 180, 270]) {
    const problem = makeBoard()
    const x = Math.round(Math.cos((angle * Math.PI) / 180))
    const y = Math.round(Math.sin((angle * Math.PI) / 180))
    problem.board.obstacles.push({
      x: 0,
      y: 0,
      width: 0.7,
      height: 0.7,
      round: true,
      angle: 0,
      layers: ["top", "bottom"],
    })
    for (const i of [-1, 1]) {
      const a = -3
      const b = i === 1 ? 3 : 2
      problem.board.nets.push({
        key: String(i),
        width: 0.12,
        pins: [
          contact("A" + i, [a * x - i * y, a * y + i * x]),
          contact("B" + i, [b * x - i * y, b * y + i * x]),
        ],
      })
    }
    problem.timing.push({ members: ["-1", "1"], skew: 0.2, fixedLengths: [] })
    const solver = new NegotiatedRoutingSolver(problem)
    solver.solve()
    expect(solver.solved).toBe(true)
    const lengths = []
    for (const net of solver.getOutput()) {
      const path = net.routes[0].path
      let transitions = 0
      let length = 0
      for (let i = 1; i < path.length; i++) {
        const p = solver.grid.point(path[i - 1])
        const q = solver.grid.point(path[i])
        if (Math.abs(path[i] - path[i - 1]) >= solver.grid.area) transitions++
        length += Math.hypot(p.x - q.x, p.y - q.y)
        expect(Math.hypot(q.x, q.y)).toBeGreaterThan(0.52)
      }
      expect(transitions).toBe(2)
      lengths.push(length)
    }
    expect(Math.abs(lengths[1] - lengths[0])).toBeLessThanOrEqual(0.200001)
  }
})
