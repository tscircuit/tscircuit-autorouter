import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("only wires on other nets sharing a layer get the extra clearance", () => {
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
  const options = {
    inputSrj: srj,
    srjWithPointPairs: srj,
    drcOptions: { traceClearance: 0.15, includeTraceContinuity: false },
  }
  const evaluate = createPipeline9AutoroutingDrcEvaluator(options)
  const evaluateBoard = createPipeline9AutoroutingDrcEvaluator({
    ...options,
    defaultScope: "board",
  })
  const wire = (
    name: string,
    y: number,
    layer = "top",
    net = name,
    width = 0.2,
  ): SimplifiedPcbTrace => ({
    type: "pcb_trace",
    pcb_trace_id: name,
    connection_name: net,
    route: [
      { route_type: "wire", x: -3, y, width, layer },
      // A shared vertex inside a continuous violation counts only once.
      { route_type: "wire", x: 0, y, width, layer },
      { route_type: "wire", x: 3, y, width, layer },
    ],
  })
  const hv = wire("hv", 0)
  // The wire point at the top of this via has no length on the top layer.
  const via: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "via_trace",
    connection_name: "via_net",
    route: [
      { route_type: "wire", x: 2, y: 0.66, width: 0.2, layer: "top" },
      {
        route_type: "via",
        from_layer: "top",
        to_layer: "bottom",
        x: 2,
        y: 0.66,
        via_diameter: 0.3,
      },
      { route_type: "wire", x: 2, y: 0.66, width: 0.2, layer: "bottom" },
      { route_type: "wire", x: 3, y: 0.66, width: 0.2, layer: "bottom" },
    ],
  }
  const others = [
    wire("sibling", 0.1, "top", "hv"),
    wire("bottom", 0.1, "bottom"),
    // A wide trace with a weaker rule still needs the full 0.5 mm edge gap.
    { ...wire("signal", -1.1, "top", "signal", 1.2), minTraceClearance: 0.2 },
    wire("unrelated", -2.1),
    via,
  ]
  const protectedHv = { ...hv, minTraceClearance: 0.5 }
  const traces = [...others, protectedHv]
  const errors = evaluate(traces).errors
  expect(errors).toHaveLength(1)
  expect(errors[0]!.type).toBe("pcb_trace_error")
  expect(errors[0]!.pcb_trace_ids).toEqual(["hv", "signal"])
  expect(errors[0]!.minimum_clearance).toBe(0.5)
  expect(errors[0]!.actual_clearance).toBeCloseTo(0.4)
  expect(evaluate(traces, { scope: "perTrace" }).errors).toEqual(errors)
  expect(evaluateBoard(traces).errors).toEqual([])

  const withPreload = createPipeline9AutoroutingDrcEvaluator({
    ...options,
    inputSrj: { ...srj, traces: [protectedHv] },
  })
  expect(withPreload(others).errors).toMatchObject([
    { pcb_trace_ids: ["hv", "signal"], minimum_clearance: 0.5 },
  ])

  expect(evaluate([hv, ...others]).errors).toEqual([])
  const zero = { ...hv, minTraceClearance: 0 }
  expect(evaluate([zero, ...others]).errors).toEqual([])
  const close = wire("close", -0.3)
  expect(evaluate([zero, close]).errors).toHaveLength(1)

  // Both a pad and a via still violate the ordinary 0.15 mm board rule.
  const near = { ...wire("near", 0.3), minTraceClearance: 0.5 }
  const nearObstacles = [near, via]
  const board = evaluate(nearObstacles)
  expect(board.errors.map((e) => e.type).sort()).toEqual([
    "pcb_pad_trace_clearance_error",
    "pcb_via_trace_clearance_error",
  ])
  expect(evaluateBoard(nearObstacles).errors).toEqual(board.errors)
  expect(evaluate(nearObstacles, { scope: "perTrace" }).errors).toEqual([])
})
