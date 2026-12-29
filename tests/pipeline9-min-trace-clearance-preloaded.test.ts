import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { minimumWireGap } from "./fixtures/minimumWireGap"

test("a saved signal can move to clear a fixed branch with a connection rule", () => {
  const hv: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "fixed",
    connection_name: "hv",
    connectsTo: ["a", "b"],
    isFixed: true,
    route: [
      { route_type: "wire", x: -1, y: 0, width: 0.2, layer: "top" },
      { route_type: "wire", x: 1, y: 0, width: 0.2, layer: "top" },
    ],
  }
  const signal: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "saved",
    connection_name: "signal",
    connectsTo: ["c", "d"],
    route: [
      { route_type: "wire", x: -5, y: 0.4, width: 0.2, layer: "top" },
      { route_type: "wire", x: 5, y: 0.4, width: 0.2, layer: "top" },
    ],
  }
  const srj: SimpleRouteJson = {
    minTraceWidth: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    layerCount: 1,
    bounds: { minX: -7, maxX: 7, minY: -4, maxY: 4 },
    obstacles: [],
    connections: [
      {
        name: "hv",
        minTraceClearance: 0.5,
        pointsToConnect: [
          { x: -1, y: 0, layer: "top", pointId: "a" },
          { x: 1, y: 0, layer: "top", pointId: "b" },
        ],
      },
    ],
    traces: [hv, signal],
  }
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.error).toBeFalsy()
  const [fixed, saved] = solver.getOutputSimpleRouteJson().traces!
  expect(fixed!.minTraceClearance).toBe(0.5)
  expect(fixed!.route).toEqual(hv.route)
  expect(saved!.__replaces_pcb_trace_id).toBe(signal.pcb_trace_id)
  expect(saved!.route[0]).toEqual(signal.route[0])
  expect(saved!.route.at(-1)).toEqual(signal.route.at(-1))
  expect(minimumWireGap(fixed!, saved!)).toBeGreaterThanOrEqual(0.5 - 1e-6)
  expect(solver.getMutatedPreloadedTraces()).toEqual([saved!])
})
