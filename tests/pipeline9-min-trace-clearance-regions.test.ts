import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("a local clearance check excludes unrelated violations and honors fixed copper on its layer", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.2,
    bounds: { minX: -10, minY: -5, maxX: 10, maxY: 5 },
    connections: [],
    obstacles: [
      {
        type: "rect",
        center: { x: 0, y: 0 },
        width: 0.4,
        height: 0.4,
        layers: ["top"],
        connectedTo: ["fixed"],
        minTraceClearance: 1.5,
      },
    ],
  }
  const wire = (name: string, y: number, layer = "top"): SimplifiedPcbTrace => ({
    type: "pcb_trace",
    pcb_trace_id: name,
    connection_name: name,
    route: [
      { route_type: "wire", x: -2, y, width: 0.2, layer },
      { route_type: "wire", x: 2, y, width: 0.2, layer },
    ],
  })
  const traces = [
    wire("near", 1.6),
    wire("below", 1.6, "bottom"),
    wire("far", 4),
    wire("far_neighbor", 4.25),
  ]
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: srj,
    srjWithPointPairs: srj,
    drcOptions: { traceClearance: 0.1, includeTraceContinuity: false },
  })
  const local = evaluate(traces, { onlyTraceClearance: true }).errors
  expect(local).toHaveLength(1)
  expect(local[0]!.pcb_trace_id).toBe("near")
  expect(local[0]!.minimum_clearance).toBe(1.5)
  expect(local[0]!.actual_clearance).toBeCloseTo(1.3, 6)
  expect(evaluate(traces).errors).toHaveLength(2)
  expect(evaluate(traces, { onlyTraceClearance: true }).errors).toEqual(local)
})
