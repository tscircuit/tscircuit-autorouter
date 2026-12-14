import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"

test("cleanup preserves the repair clearance tolerance with fixed copper", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    minTraceToPadEdgeClearance: 0.2,
    bounds: { minX: 0, minY: 0, maxX: 6, maxY: 5 },
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 1, y: 1, layer: "top", pcb_port_id: "a" },
          { x: 5, y: 1, layer: "top", pcb_port_id: "b" },
        ],
      },
      {
        name: "fixed",
        pointsToConnect: [
          { x: 1, y: 4, layer: "top", pcb_port_id: "c" },
          { x: 5, y: 4, layer: "top", pcb_port_id: "d" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        center: { x: 3, y: 1.537 },
        width: 0.5,
        height: 0.5,
        layers: ["top"],
        connectedTo: ["other"],
        circuitJsonMetadata: { pcb_smtpad_id: "pad_other" },
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "fixed",
        connection_name: "fixed",
        isFixed: true,
        route: [
          {
            route_type: "wire",
            layer: "top",
            x: 1,
            y: 4,
            width: 0.1,
            start_pcb_port_id: "c",
          },
          {
            route_type: "wire",
            layer: "top",
            x: 5,
            y: 4,
            width: 0.1,
            end_pcb_port_id: "d",
          },
        ],
      },
    ],
  }
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj)
  pipeline.solve()
  expect(pipeline.solved).toBeTrue()
  const { isValid } = pipeline.effortCleanupSolver!.params
  const route: HighDensityRoute = {
    connectionName: "signal",
    traceThickness: 0.1,
    viaDiameter: 0.3,
    vias: [],
    route: [
      { x: 1, y: 1, z: 0, pcb_port_id: "a" },
      { x: 5, y: 1, z: 0, pcb_port_id: "b" },
    ],
  }
  // The pad edge is 0.287 mm from the centerline. At 0.174 mm wide the
  // trace meets the 0.2 mm rule exactly, while 0.18 mm leaves only 0.197 mm.
  expect(isValid([route])).toBeTrue()
  expect(isValid([{ ...route, traceThickness: 0.174 }], [route])).toBeTrue()
  expect(isValid([{ ...route, traceThickness: 0.18 }], [route])).toBeFalse()

  // A movable preload keeps the normal tolerance used by joint repair.
  const movable = new AutoroutingPipelineSolver9_PreloadedTraceGraph({
    ...srj,
    traces: srj.traces!.map((trace) => ({ ...trace, isFixed: false })),
  })
  movable.solve()
  expect(movable.solved).toBeTrue()
  expect(
    movable.effortCleanupSolver!.params.isValid(
      [{ ...route, traceThickness: 0.18 }],
      [route],
    ),
  ).toBeTrue()
})
