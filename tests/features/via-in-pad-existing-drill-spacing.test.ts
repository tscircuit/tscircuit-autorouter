import { expect, test } from "bun:test"
import { ViaInPadTerminalSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/ViaInPadTerminalSolver"
import type { SimpleRouteJson } from "lib/types"

test("off-centre supplied vias keep their drill clearance from new same-net pad vias", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaPadDiameter: 0.3,
    minViaHoleDiameter: 0.1,
    minViaHoleEdgeToViaHoleEdgeClearance: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    allowViaInPad: true,
    bounds: { minX: -1, maxX: 3, minY: -1, maxY: 1 },
    connections: [
      {
        name: "CLOCK_BRANCH",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "clock_pad" },
          { x: 2, y: 0, layer: "bottom", pcb_port_id: "capacitor_pad" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        componentId: "U1",
        center: { x: 0, y: 0 },
        width: 0.35,
        height: 0.35,
        layers: ["top"],
        connectedTo: ["clock_pad", "CLOCK_BRANCH"],
      },
      {
        type: "rect",
        componentId: "C1",
        center: { x: 2, y: 0 },
        width: 0.6,
        height: 0.6,
        layers: ["bottom"],
        connectedTo: ["capacitor_pad", "CLOCK_BRANCH"],
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "supplied_clock",
        connection_name: "CLOCK_BRANCH",
        connectsTo: ["clock_pad"],
        route: [
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
          { route_type: "wire", x: 0.1, y: 0, layer: "top", width: 0.1 },
          {
            route_type: "via",
            x: 0.1,
            y: 0,
            from_layer: "top",
            to_layer: "bottom",
            via_diameter: 0.3,
            via_hole_diameter: 0.1,
          },
        ],
      },
    ],
  }
  const original = structuredClone(input)
  const solver = new ViaInPadTerminalSolver({
    srj: input,
    landViaInPadTerminals: true,
  })
  solver.solve()
  expect(solver.solved).toBeTrue()
  expect(solver.viaInPadTerminals).toHaveLength(1)
  expect(solver.viaInPadTerminals[0]).toMatchObject({ x: 2, y: 0 })
  expect(input).toEqual(original)
})
