import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("local clearance covers foreign pads, vias and wires only on shared layers", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.2,
    bounds: { minX: -5, minY: -4, maxX: 5, maxY: 4 },
    connections: [],
    obstacles: [
      {
        type: "rect",
        center: { x: -2, y: 0.6 },
        width: 0.2,
        height: 0.2,
        layers: ["top"],
        connectedTo: ["foreign"],
        circuitJsonMetadata: { pcb_smtpad_id: "pad" },
      },
    ],
  }
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: srj,
    srjWithPointPairs: srj,
    drcOptions: { traceClearance: 0.15, includeTraceContinuity: false },
  })
  const wire = (
    name: string,
    y: number,
    layer = "top",
    net = name,
  ): SimplifiedPcbTrace => ({
    type: "pcb_trace",
    pcb_trace_id: name,
    connection_name: net,
    route: [
      { route_type: "wire", x: -3, y, width: 0.2, layer },
      { route_type: "wire", x: 3, y, width: 0.2, layer },
    ],
  })
  const hv = wire("hv", 0)
  const others: SimplifiedPcbTrace[] = [
    wire("sibling", 0.1, "top", "hv"),
    wire("bottom", 0.1, "bottom"),
    wire("signal", -0.6),
    wire("unrelated", -1),
    {
      type: "pcb_trace",
      pcb_trace_id: "via_trace",
      connection_name: "via_net",
      route: [
        {
          route_type: "via",
          from_layer: "top",
          to_layer: "bottom",
          x: 2,
          y: 0.6,
          via_diameter: 0.3,
        },
      ],
    },
  ]
  const errors = evaluate([...others, { ...hv, minTraceClearance: 0.5 }]).errors
  const local = evaluate([...others, { ...hv, minTraceClearance: 0.5 }], {
    onlyTraceClearance: true,
  })
  expect(local.errors).toEqual(errors)
  expect(errors.map((error) => error.type).sort()).toEqual([
    "pcb_pad_trace_clearance_error",
    "pcb_trace_error",
    "pcb_via_trace_clearance_error",
  ])
  for (const error of errors) expect(error.minimum_clearance).toBe(0.5)
  expect(evaluate([hv, ...others]).errors).toEqual([])
  const zero = { ...hv, minTraceClearance: 0 }
  expect(evaluate([zero, ...others]).errors).toEqual([])
  const close = wire("close", -0.3)
  expect(evaluate([zero, close]).errors).toHaveLength(1)
})
