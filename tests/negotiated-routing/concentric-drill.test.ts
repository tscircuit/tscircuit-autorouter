import { expect, test } from "bun:test"
import { prepareGrid } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("capped via masks remain reciprocal across widths and sub-grid pad positions", () => {
  for (const offset of [-0.024, 0, 0.024]) {
    const input = makeBoard()
    const { board } = input
    board.pitch = 0.05
    board.allowViaInPad = true
    board.viaDiameter = 0.25
    board.viaClearance = 0.15
    const pad = contact("pin", [offset, 0])
    board.nets = [
      { key: "launch", width: 0.11, pins: [pad] },
      { key: "nearby", width: 0.1, pins: [contact("port", [1, 0])] },
    ]
    board.obstacles.push({
      ...pad,
      width: 0.25,
      height: 0.25,
      angle: 0,
      round: true,
      surfacePad: true,
      owner: "launch",
    })
    const grid = prepareGrid(input)
    const via = grid.index(pad)
    const launch = grid.nets.get("launch")!
    expect(grid.canDrill(via, launch.id)).toBe(true)
    expect(grid.drillPoint(via).x).toBeCloseTo(offset, 8)
    launch.routes = [{ pin: 0, path: [via, via + grid.area], planeDrop: false }]
    for (const net of grid.nets.values()) {
      const track = {
        ...net,
        routes: [{ pin: 0, path: [via + 7], planeDrop: false }],
      }
      const slot = (via + 7) * grid.widths.length + net.profile
      grid.stamp(launch, 1)
      const blocked = grid.tracks[slot] > 0
      grid.stamp(launch, -1)
      expect(grid.tracks[slot]).toBe(0)
      grid.stamp(track, 1)
      expect(grid.drills[via] > 0).toBe(blocked)
      grid.stamp(track, -1)
      expect(grid.drills[via]).toBe(0)
      expect(blocked).toBe(offset > 0)
    }
  }
})
