import { expect, test } from "bun:test"
import { minimumWireGap } from "./fixtures/minimumWireGap"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("Pipeline 9 keeps the larger edge clearance on either side of fixed copper", () => {
  for (const protectFixed of [false, true]) {
    const fixed: SimplifiedPcbTrace = {
      type: "pcb_trace",
      pcb_trace_id: "fixed",
      connection_name: "short",
      isFixed: true,
      minTraceClearance: protectFixed ? 0.5 : 0.15,
      route: [
        { route_type: "wire", x: -1, y: 0.4, width: 0.2, layer: "top" },
        { route_type: "wire", x: 1, y: 0.4, width: 0.2, layer: "top" },
      ],
    }
    const srj: SimpleRouteJson = {
      layerCount: 2,
      minTraceWidth: 0.2,
      minTraceToPadEdgeClearance: 0.1,
      bounds: { minX: -7, minY: -4, maxX: 7, maxY: 4 },
      obstacles: [],
      traces: [fixed],
      connections: [
        {
          name: "long",
          minTraceClearance: protectFixed ? 0.15 : 0.5,
          pointsToConnect: [
            { x: -5, y: 0, layer: "top", pointId: "a" },
            { x: 5, y: 0, layer: "top", pointId: "b" },
          ],
        },
      ],
    }
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.error).toBeFalsy()
    const [trace] = solver.getOutputSimplifiedPcbTraces()
    expect(trace!.connection_name).toBe("long")
    for (const point of trace!.route) {
      expect(point.route_type).toBe("wire")
      if (point.route_type === "wire") expect(point.width).toBe(0.2)
    }
    expect(minimumWireGap(trace!, fixed)).toBeGreaterThanOrEqual(0.5 - 1e-6)
  }
})
