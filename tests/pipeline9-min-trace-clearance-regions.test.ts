import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("a local clearance check excludes unrelated violations and honors fixed copper on its layer", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.2,
    bounds: { minX: -10, minY: -5, maxX: 10, maxY: 5 },
    connections: [],
    // This obstacle is 0.3 mm from the fixed wire, within its 1.5 mm
    // trace rule but outside the board's 0.1 mm obstacle clearance.
    obstacles: [
      {
        type: "rect",
        center: { x: 0, y: -0.5 },
        width: 0.2,
        height: 0.2,
        layers: ["top"],
        connectedTo: ["other"],
      },
    ],
  }
  const wire = (
    name: string,
    y: number,
    layer = "top",
    width = 0.2,
  ): SimplifiedPcbTrace => ({
    type: "pcb_trace",
    pcb_trace_id: name,
    connection_name: name,
    route: [
      { route_type: "wire", x: -2, y, width, layer },
      { route_type: "wire", x: 2, y, width, layer },
    ],
  })
  const traces = [
    // Its centerline is outside the search gap, but the near edge is inside.
    wire("near", 2.1, "top", 1.2),
    wire("below", 1.5, "bottom"),
    { ...wire("fixed", 0), isFixed: true, minTraceClearance: 1.5 },
    wire("far", 4),
    wire("far_neighbor", 4.25),
  ]
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: srj,
    srjWithPointPairs: srj,
    drcOptions: { traceClearance: 0.1, includeTraceContinuity: false },
  })
  const local = evaluate(traces, { traceRules: "only" }).errors
  expect(local).toHaveLength(1)
  expect(local[0]!.pcb_trace_error_id).toContain("near")
  expect(local[0]!.minimum_clearance).toBe(1.5)
  expect(local[0]!.actual_clearance).toBeCloseTo(1.4, 6)
  expect(evaluate(traces, { traceRules: "include" }).errors).toHaveLength(2)
  expect(evaluate(traces, { traceRules: "only" }).errors).toEqual(local)
  const close = { ...wire("close", -0.25), minTraceClearance: 1.5 }
  const board = evaluate([close], { traceRules: "include" })
  expect(board.errors[0]!.drc_source).toBe("fixed_copper")
  expect(board.errors[0]!.minimum_clearance).toBe(0.1)
})
