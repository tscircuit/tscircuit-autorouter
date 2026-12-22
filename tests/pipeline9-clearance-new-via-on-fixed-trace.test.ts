import { expect, test } from "bun:test"
import { getPipeline9ClearanceViolations } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getPipeline9ClearanceViolations"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("a new via touching a fixed wire reports the via's connection", (): void => {
  const wire: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "clock",
    connection_name: "CLK",
    isFixed: true,
    route: [
      { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.1 },
      { route_type: "wire", x: 1, y: 0, layer: "top", width: 0.1 },
    ],
  }

  const via: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "data",
    connection_name: "DATA",
    route: [
      {
        route_type: "via",
        x: 0,
        y: 0,
        from_layer: "top",
        to_layer: "bottom",
        via_diameter: 0.6,
        via_hole_diameter: 0.3,
      },
    ],
  }

  const input: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -2, minY: -2, maxX: 2, maxY: 2 },
    obstacles: [],
    connections: [
      {
        name: "CLK",
        pointsToConnect: [
          { x: -1, y: 0, layer: "top" },
          { x: 1, y: 0, layer: "top" },
        ],
      },
      {
        name: "DATA",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top" },
          { x: 0, y: 0, layer: "bottom" },
        ],
      },
    ],
    traces: [wire],
  }

  const violations = getPipeline9ClearanceViolations(input, input, [via])

  expect(violations).toHaveLength(1)
  expect(violations[0].connectionNames).toEqual(["DATA"])
  expect(violations[0].center).toEqual({ x: 0, y: 0 })
})
