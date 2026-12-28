import { expect, test } from "bun:test"
import { addViaInPadVias } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/addViaInPadVias"
import type { ViaInPadTerminal } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/ViaInPadTerminalSolver"
import type { SimplifiedPcbTrace } from "lib/types"

test.failing("a layer change in the corner of an offered land is led to the drill at its centre", (): void => {
  const land: ViaInPadTerminal = {
    x: 5,
    y: 3,
    padLayer: "top",
    viaDiameter: 0.4,
    viaHoleDiameter: 0.2,
  }
  // The corner lies 0.27 mm from the centre, outside the 0.2 mm barrel land.
  const corner = { x: 5.19, y: 3.19 }
  const platedHole = { x: 8, y: 3 }
  const trace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "ground",
    connection_name: "ground",
    route: [
      { route_type: "wire", x: 2, y: 3, width: 0.1, layer: "top" },
      { route_type: "wire", ...corner, width: 0.1, layer: "top" },
      {
        route_type: "through_obstacle",
        start: corner,
        end: corner,
        from_layer: "top",
        to_layer: "inner1",
        width: 0.1,
      },
      { route_type: "wire", ...corner, width: 0.1, layer: "inner1" },
      { route_type: "wire", ...platedHole, width: 0.1, layer: "inner1" },
      {
        route_type: "through_obstacle",
        start: platedHole,
        end: platedHole,
        from_layer: "inner1",
        to_layer: "bottom",
        width: 0.1,
      },
      { route_type: "wire", ...platedHole, width: 0.1, layer: "bottom" },
      { route_type: "wire", x: 9, y: 3, width: 0.1, layer: "bottom" },
    ],
  }
  const original = structuredClone(trace)

  const [drilled] = addViaInPadVias([trace], [land])

  expect(drilled!.route).toEqual([
    ...original.route.slice(0, 2),
    { route_type: "wire", x: 5, y: 3, width: 0.1, layer: "top" },
    {
      route_type: "via",
      x: 5,
      y: 3,
      from_layer: "top",
      to_layer: "inner1",
      via_diameter: 0.4,
      via_hole_diameter: 0.2,
    },
    { route_type: "wire", x: 5, y: 3, width: 0.1, layer: "inner1" },
    // The hole at x = 8 is already plated, so it needs no second drill.
    ...original.route.slice(3),
  ])
  expect(trace).toEqual(original)
})
