import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import type { SimpleRouteJson } from "lib/types"

test("port names alone cannot turn an incomplete trace into a completed branch", () => {
  const pointsToConnect = ["a", "b", "c"].map((port, x) => ({
    x,
    y: 0,
    layer: "top",
    pcb_port_id: port,
  }))
  const input: SimpleRouteJson = {
    bounds: { minX: -1, minY: -1, maxX: 3, maxY: 1 },
    layerCount: 4,
    minTraceWidth: 0.1,
    connections: [{ name: "clock", pointsToConnect }],
    obstacles: [],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "lane",
        connection_name: "path",
        isFixed: true,
        connectsTo: ["a", "b"],
        route: [
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
          { route_type: "wire", x: 0.5, y: 0, layer: "top", width: 0.1 },
        ],
      },
    ],
  }
  expect(planPreloadedBranches(input)).toBeUndefined()
})
