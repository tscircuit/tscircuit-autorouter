import { expect, test } from "bun:test"
import { PreloadedTraceGraphSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/PreloadedTraceGraphSolver"
import type { SimpleRouteJson } from "lib/types"

test("a selected board router exposes its child and propagates failure", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.19,
    minTraceToPadEdgeClearance: 0.1,
    bounds: { minX: -0.4, minY: -0.4, maxX: 2, maxY: 2 },
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 0, y: 0.8, layer: "top", pcb_port_id: "pad-0-0.8" },
          { x: 1.6, y: 0.8, layer: "top", pcb_port_id: "pad-1.6-0.8" },
        ],
      },
    ],
    obstacles: [0, 0.8, 1.6].flatMap((x) =>
      [0, 0.8, 1.6].map((y) => ({
        type: "rect",
        shape: "circle",
        componentId: "U1",
        center: { x, y },
        width: 0.4,
        height: 0.4,
        layers: ["top"],
        connectedTo: [`pad-${x}-${y}`],
      })),
    ),
    traces: ["top", "inner1", "inner2", "bottom"].map((layer) => ({
      type: "pcb_trace",
      pcb_trace_id: `barrier-${layer}`,
      connection_name: "barrier",
      isFixed: true,
      route: [
        { route_type: "wire", x: 0.8, y: -0.4, layer, width: 0.19 },
        { route_type: "wire", x: 0.8, y: 2, layer, width: 0.19 },
      ],
    })),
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
          bounds: {
            __type: "rect",
            minX: -0.2,
            minY: -0.2,
            maxX: 1.8,
            maxY: 1.8,
          },
        },
      ],
    },
  })
  const child = solver.activeSubSolver
  expect(child).not.toBeNull()
  solver.solve()
  expect(child!.failure).toBe("no_path")
  expect(solver.failed).toBeTrue()
  expect(solver.solved).toBeFalse()
  expect(solver.error).toBe(`BGA escape routing: ${child!.error}`)
  expect(solver.activeSubSolver).toBe(child)
  expect(solver.completedBoardPlan).toBeUndefined()
})
