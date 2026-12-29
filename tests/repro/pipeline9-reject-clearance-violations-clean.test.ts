import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("issue 3130: Pipeline9 succeeds with empty clearanceViolations when all routes meet clearance", (): void => {
  const srj: SimpleRouteJson = {
    layerCount: 1,
    minTraceWidth: 0.2,
    minViaDiameter: 0.6,
    minTraceToPadEdgeClearance: 0.35,
    bounds: { minX: -5, maxX: 5, minY: -3, maxY: 3 },
    obstacles: [
      {
        type: "rect",
        layers: ["top"],
        center: { x: -3.5, y: 0 },
        width: 0.6,
        height: 0.6,
        connectedTo: ["conn_A", "port_A1"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 3.5, y: 0 },
        width: 0.6,
        height: 0.6,
        connectedTo: ["conn_A", "port_A2"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 0, y: 2.0 },
        width: 1.0,
        height: 1.0,
        connectedTo: ["net_wall_top"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 0, y: -2.0 },
        width: 1.0,
        height: 1.0,
        connectedTo: ["net_wall_bot"],
      },
    ],
    connections: [
      {
        name: "conn_A",
        pointsToConnect: [
          { x: -3.5, y: 0, layer: "top", pcb_port_id: "port_A1" },
          { x: 3.5, y: 0, layer: "top", pcb_port_id: "port_A2" },
        ],
      },
    ],
  }

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    rejectClearanceViolations: true,
  })
  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)
  expect(solver.error).toBeNull()
  expect(solver.clearanceViolations).toEqual([])
  expect(solver.unroutedConnectionNames).toEqual([])
  expect(solver.getOutputSimplifiedPcbTraces()).toHaveLength(1)
})
