import { expect, test } from "bun:test"
import { addViaInPadVias } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/addViaInPadVias"
import type { SimplifiedPcbTrace } from "lib/types"

test("offered terminal lands emit physical drills for through-obstacle crossings", (): void => {
  const traces: SimplifiedPcbTrace[] = [
    {
      type: "pcb_trace",
      pcb_trace_id: "signal",
      connection_name: "signal",
      route: [
        { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.1 },
        { route_type: "wire", x: -0.14, y: 0.14, layer: "top", width: 0.1 },
        {
          route_type: "through_obstacle",
          start: { x: -0.14, y: 0.14 },
          end: { x: -0.14, y: 0.14 },
          from_layer: "top",
          to_layer: "bottom",
          width: 0.1,
        },
        {
          route_type: "wire",
          x: -0.14,
          y: 0.14,
          layer: "bottom",
          width: 0.1,
        },
        { route_type: "wire", x: 1, y: 0, layer: "bottom", width: 0.1 },
      ],
    },
  ]
  const original = structuredClone(traces)
  const terminals = [
    {
      x: 0,
      y: 0,
      padLayer: "top",
      viaDiameter: 0.3,
      viaHoleDiameter: 0.15,
    },
  ]
  const result = addViaInPadVias(traces, terminals)
  expect(
    result[0]!.route.filter((point) => point.route_type === "via"),
  ).toEqual([
    {
      route_type: "via",
      x: 0,
      y: 0,
      from_layer: "top",
      to_layer: "bottom",
      via_diameter: 0.3,
      via_hole_diameter: 0.15,
    },
  ])
  expect(
    result[0]!.route.some((point) => point.route_type === "through_obstacle"),
  ).toBe(false)
  expect(addViaInPadVias(traces, [{ ...terminals[0]!, x: 2 }])).toEqual(
    original,
  )
  const planar: SimplifiedPcbTrace = {
    ...traces[0]!,
    route: [
      {
        route_type: "through_obstacle",
        start: { x: -0.14, y: 0.14 },
        end: { x: 0.14, y: 0.14 },
        from_layer: "top",
        to_layer: "top",
        width: 0.1,
      },
    ],
  }
  expect(addViaInPadVias([planar], terminals)).toEqual([planar])
  const planeDrop: SimplifiedPcbTrace = {
    ...traces[0]!,
    isFixed: true,
    route: [
      { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
      {
        route_type: "via",
        x: 0,
        y: 0,
        from_layer: "top",
        to_layer: "inner1",
        via_diameter: 0.3,
        via_hole_diameter: 0.15,
      },
      { route_type: "wire", x: 0, y: 0, layer: "inner1", width: 0.1 },
    ],
  }
  expect(addViaInPadVias([planeDrop], terminals)).toEqual([planeDrop])
  expect(traces).toEqual(original)
})
