import { expect, test } from "bun:test"
import { ViaInPadTerminalSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/ViaInPadTerminalSolver"
import type { SimpleRouteJson } from "lib/types"

test("via-in-pad terminals cross reference pours while retaining native-layer clearance", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaPadDiameter: 0.3,
    minViaHoleDiameter: 0.15,
    minViaEdgeToPadEdgeClearance: 0.1,
    allowViaInPad: true,
    bounds: { minX: -2, maxX: 2, minY: -2, maxY: 2 },
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: -1, y: 0, layer: "top", pcb_port_id: "start" },
          { x: 1, y: 0, layer: "bottom", pcb_port_id: "end" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        shape: "circle",
        componentId: "U1",
        layers: ["top"],
        center: { x: -1, y: 0 },
        width: 0.4,
        height: 0.4,
        connectedTo: ["start"],
      },
      {
        type: "rect",
        shape: "circle",
        componentId: "U2",
        layers: ["bottom"],
        center: { x: 1, y: 0 },
        width: 0.4,
        height: 0.4,
        connectedTo: ["end"],
      },
      {
        type: "rect",
        layers: ["inner1", "inner2"],
        center: { x: 0, y: 0 },
        width: 4,
        height: 4,
        connectedTo: ["GND"],
        isCopperPour: true,
      },
    ],
  }
  const original = structuredClone(input)
  const solver = new ViaInPadTerminalSolver({
    srj: input,
    landViaInPadTerminals: true,
  })
  solver.solve()
  expect(solver.viaInPadTerminals).toEqual([
    { x: -1, y: 0, padLayer: "top", viaDiameter: 0.3, viaHoleDiameter: 0.15 },
    { x: 1, y: 0, padLayer: "bottom", viaDiameter: 0.3, viaHoleDiameter: 0.15 },
  ])
  expect(solver.viaLands.map((land) => land.layers)).toEqual([
    ["top", "inner1", "inner2", "bottom"],
    ["top", "inner1", "inner2", "bottom"],
  ])
  const nativePour = new ViaInPadTerminalSolver({
    srj: {
      ...input,
      obstacles: [
        ...input.obstacles,
        {
          type: "rect",
          layers: ["top"],
          center: { x: -1, y: 0 },
          width: 1,
          height: 1,
          connectedTo: ["GND"],
          isCopperPour: true,
        },
      ],
    },
    landViaInPadTerminals: true,
  })
  nativePour.solve()
  expect(nativePour.viaInPadTerminals.map((terminal) => terminal.x)).toEqual([
    1,
  ])
  const foreignPad = new ViaInPadTerminalSolver({
    srj: {
      ...input,
      obstacles: [
        ...input.obstacles,
        {
          type: "rect",
          layers: ["bottom"],
          center: { x: -1, y: 0 },
          width: 0.4,
          height: 0.4,
          connectedTo: ["other"],
        },
      ],
    },
    landViaInPadTerminals: true,
  })
  foreignPad.solve()
  expect(foreignPad.viaInPadTerminals.map((terminal) => terminal.x)).toEqual([
    1,
  ])
  expect(input).toEqual(original)
})
