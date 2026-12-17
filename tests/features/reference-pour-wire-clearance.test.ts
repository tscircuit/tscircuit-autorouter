import { expect, test } from "bun:test"
import { createPipeline9FixedCopperDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9FixedCopperDrcEvaluator"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("reference pours reject signal wires while permitting barrel openings", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaDiameter: 0.3,
    minTraceToPadEdgeClearance: 0.1,
    bounds: { minX: -2, maxX: 2, minY: -2, maxY: 2 },
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: -1, y: 0, layer: "inner1" },
          { x: 1, y: 0, layer: "inner1" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        layers: ["inner1"],
        center: { x: 0, y: 0 },
        width: 4,
        height: 4,
        connectedTo: ["GND"],
        isCopperPour: true,
      },
    ],
  }
  const original = structuredClone(input)
  const evaluate = createPipeline9FixedCopperDrcEvaluator({
    inputSrj: input,
    srjWithPointPairs: input,
    representedPadObstacleIndexes: new Set(),
  })
  const wire: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "wire",
    connection_name: "signal",
    route: [
      { route_type: "wire", x: -1, y: 0, layer: "inner1", width: 0.1 },
      { route_type: "wire", x: 1, y: 0, layer: "inner1", width: 0.1 },
    ],
  }
  expect(evaluate([wire])).toMatchObject([{ type: "pcb_trace_error" }])
  expect(evaluate([{ ...wire, connection_name: "GND" }])).toEqual([])
  expect(
    evaluate([
      {
        type: "pcb_trace",
        pcb_trace_id: "barrel",
        connection_name: "signal",
        route: [
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
          {
            route_type: "via",
            x: 0,
            y: 0,
            from_layer: "top",
            to_layer: "bottom",
            via_diameter: 0.3,
            via_hole_diameter: 0.15,
          },
          { route_type: "wire", x: 0, y: 0, layer: "bottom", width: 0.1 },
        ],
      },
    ]),
  ).toEqual([])
  expect(input).toEqual(original)
})
