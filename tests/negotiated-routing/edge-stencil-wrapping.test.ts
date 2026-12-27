import { expect, test } from "bun:test"
import {
  NegotiatedRoutingSolver,
  prepareGrid,
} from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"
import { contact, makeBoard } from "./board"

test("edge-adjacent track and via stamps do not wrap across rows or bleed between layers", () => {
  const input = makeBoard()
  const { board } = input
  board.pitch = 0.1
  board.viaDiameter = 0.5
  board.clearance = 0.2
  board.viaClearance = 0.3
  board.edgeClearance = 0.2
  board.nets = [
    {
      key: "LEFT_EDGE",
      width: 0.2,
      pins: [
        { id: "L1", x: -4.6, y: 0, layers: ["top"] },
        { id: "L2", x: -4.6, y: 1, layers: ["top"] },
      ],
    },
    {
      key: "BOTTOM_EDGE_BACK",
      width: 0.4,
      pins: [
        { id: "B1", x: 0, y: -3.5, layers: ["bottom"] },
        { id: "B2", x: 1, y: -3.5, layers: ["bottom"] },
      ],
    },
  ]

  const grid = prepareGrid(input)
  const leftNet = grid.nets.get("LEFT_EDGE")!
  const bottomNet = grid.nets.get("BOTTOM_EDGE_BACK")!
  const profiles = grid.widths.length

  // Stamp a trace cell near the left edge (x = -4.6, col = 4; drill stencil radius = 7 cells).
  const leftCell = grid.index({ x: -4.6, y: 0 })
  leftNet.routes = [{ pin: 0, path: [leftCell], planeDrop: false }]
  grid.stamp(leftNet, 1)

  // Must NOT wrap to the right edge of the previous row (x = +4.9, y = -0.1).
  const wrappedRightEdge = grid.index({ x: 4.9, y: -0.1 })
  expect(grid.drills[wrappedRightEdge]).toBe(0)
  expect(grid.tracks[wrappedRightEdge * profiles + leftNet.profile]).toBe(0)
  grid.stamp(leftNet, -1)

  // Stamp a trace cell near the bottom edge on the bottom layer (z = 1, row = 5; 0.4mm track stencil radius = 6 cells).
  const bottomCell = grid.area + grid.index({ x: 0, y: -3.5 })
  bottomNet.routes = [{ pin: 0, path: [bottomCell], planeDrop: false }]
  grid.stamp(bottomNet, 1)

  // Must NOT bleed into the top edge of the top layer (z = 0, y = +4.0).
  const topEdgeTopLayer = grid.index({ x: 0, y: 4.0 })
  expect(grid.tracks[topEdgeTopLayer * profiles + bottomNet.profile]).toBe(0)
  grid.stamp(bottomNet, -1)

  // Stamp a through-via near the bottom edge (y = -3.4, row = 6; via-to-wire stencil radius = 8 cells).
  const edgeViaXY = grid.index({ x: 0, y: -3.4 })
  bottomNet.routes = [
    { pin: 0, path: [edgeViaXY, grid.area + edgeViaXY], planeDrop: false },
  ]
  grid.stamp(bottomNet, 1)
  expect(grid.tracks[topEdgeTopLayer * profiles + bottomNet.profile]).toBe(0)
  expect(grid.drills[topEdgeTopLayer]).toBe(0)
  grid.stamp(bottomNet, -1)
})

test("bottom-layer trace near bottom edge does not block top-layer trace near top edge", () => {
  const input = makeBoard()
  const { board } = input
  board.pitch = 0.1
  board.viaDiameter = 0.4
  board.clearance = 0.55
  board.viaClearance = 0.55
  board.edgeClearance = 0.15
  // Even though BOTTOM_BACK (bottom layer, y=-3.6) and TOP_FRONT (top layer, y=+3.6)
  // are 7.2 mm apart on opposite layers, the 0.95 mm (10-cell) track stencil wraps across
  // row 0 of layer 1 into row 76 (y=+3.6) of layer 0 if row/layer bounds are not checked.
  board.nets = [
    {
      key: "BOTTOM_BACK",
      width: 0.4,
      pins: [
        { id: "BB1", x: -1, y: -3.6, layers: ["bottom"] },
        { id: "BB2", x: 1, y: -3.6, layers: ["bottom"] },
      ],
    },
    {
      key: "TOP_FRONT",
      width: 0.4,
      pins: [
        { id: "TF1", x: -1, y: 3.6, layers: ["top"] },
        { id: "TF2", x: 1, y: 3.6, layers: ["top"] },
      ],
    },
  ]

  const solver = new NegotiatedRoutingSolver(input)
  solver.solve()
  expect(solver.solved).toBe(true)

  // Both nets should stay straight at y = -3.6 and y = +3.6 without deflecting from each other.
  const topNet = solver.grid.nets.get("TOP_FRONT")!
  const bottomNet = solver.grid.nets.get("BOTTOM_BACK")!
  for (const cell of topNet.routes[0]!.path) {
    expect(solver.grid.point(cell).y).toBeCloseTo(3.6, 6)
  }
  for (const cell of bottomNet.routes[0]!.path) {
    expect(solver.grid.point(cell).y).toBeCloseTo(-3.6, 6)
  }
})

test("off-grid via-in-pad near left edge does not corrupt drill counts when a wire is stamped on the right edge", () => {
  const input = makeBoard()
  const { board } = input
  board.pitch = 0.05
  board.allowViaInPad = true
  board.viaDiameter = 0.25
  board.clearance = 0.15
  board.viaClearance = 0.35
  board.edgeClearance = 0.05
  const pad = contact("P1", [-4.774, 0])
  board.nets = [
    { key: "LAUNCH", width: 0.1, pins: [pad] },
    { key: "FAR_RIGHT", width: 0.1, pins: [contact("R1", [4.9, 0])] },
  ]
  board.obstacles.push({
    ...pad,
    width: 0.25,
    height: 0.25,
    angle: 0,
    round: true,
    surfacePad: true,
    owner: "LAUNCH",
  })

  const grid = prepareGrid(input)
  const launch = grid.nets.get("LAUNCH")!
  const farRight = grid.nets.get("FAR_RIGHT")!
  const viaCell = grid.index(pad)
  const rightWireCell = grid.index({ x: 4.9, y: -0.05 })

  // Stamping a wire on the far right edge must NOT alter drill occupancy at the left-edge via!
  farRight.routes = [{ pin: 0, path: [rightWireCell], planeDrop: false }]
  grid.stamp(farRight, 1)
  expect(grid.drills[viaCell]).toBe(0)
  grid.stamp(farRight, -1)
  expect(grid.drills[viaCell]).toBe(0)

  // And stamping the left-edge via must NOT alter track occupancy on the far right edge!
  launch.routes = [
    { pin: 0, path: [viaCell, viaCell + grid.area], planeDrop: false },
  ]
  grid.stamp(launch, 1)
  expect(
    grid.tracks[rightWireCell * grid.widths.length + farRight.profile],
  ).toBe(0)
  grid.stamp(launch, -1)
  expect(
    grid.tracks[rightWireCell * grid.widths.length + farRight.profile],
  ).toBe(0)
})
