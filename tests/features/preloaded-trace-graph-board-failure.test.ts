import { expect, test } from "bun:test"
import { PreloadedTraceGraphSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/PreloadedTraceGraphSolver"
import type { SimpleRouteJson } from "lib/types"

test("a selected board router exposes its child and propagates failure", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.19,
    minTraceToPadEdgeClearance: 0.1,
    bounds: { minX: -2, minY: -2, maxX: 10002, maxY: 10002 },
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "start" },
          { x: 10000, y: 10000, layer: "top", pcb_port_id: "end" },
        ],
      },
    ],
    obstacles: [-0.8, 0, 0.8].flatMap((x) =>
      [-0.8, 0, 0.8].map((y) => ({
        type: "rect",
        shape: "circle",
        componentId: "U1",
        center: { x, y },
        width: 0.4,
        height: 0.4,
        layers: ["top"],
        connectedTo: [],
      })),
    ),
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "fixed",
        connection_name: "fixed",
        isFixed: true,
        route: [
          { route_type: "wire", x: 5, y: 5, layer: "inner1", width: 0.19 },
          { route_type: "wire", x: 6, y: 5, layer: "inner1", width: 0.19 },
        ],
      },
    ],
  }
  const solver = new PreloadedTraceGraphSolver({
    sharedEdgeSegments: [],
    srj: input,
    bgaEscapeBoard: {
      inputSrj: input,
      pointPairs: input.connections,
      components: [
        {
          componentId: "U1",
          componentKind: "bga",
          bounds: { __type: "rect", minX: -1, minY: -1, maxX: 1, maxY: 1 },
        },
      ],
    },
  })
  const child = solver.activeSubSolver
  expect(child).not.toBeNull()
  solver.step()
  expect(child!.failure).toBe("grid_budget")
  expect(solver.failed).toBeTrue()
  expect(solver.solved).toBeFalse()
  expect(solver.error).toBe(`BGA escape routing: ${child!.error}`)
  expect(solver.activeSubSolver).toBe(child)
  expect(solver.completedBoardPlan).toBeUndefined()
})
