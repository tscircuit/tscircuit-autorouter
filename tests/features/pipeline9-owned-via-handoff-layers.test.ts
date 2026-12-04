import { expect, test } from "bun:test"
import { PreprocessSimpleRouteJsonWithoutTraceObstaclesSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/PreprocessSimpleRouteJsonWithoutTraceObstaclesSolver"
import type { SimpleRouteJson } from "lib/types"

test("fixed virtual handoffs expose only their owned via's physical layers", (): void => {
  for (const allowBlindAndBuriedVias of [false, true]) {
    const input: SimpleRouteJson = {
      layerCount: 4,
      minTraceWidth: 0.08,
      minViaDiameter: 0.35,
      allowBlindAndBuriedVias,
      bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
      obstacles: [],
      connections: [
        {
          name: "GROUND",
          pointsToConnect: [
            { x: 0, y: 0, layer: "inner1", pointId: "escape" },
            { x: 0, y: 0, layer: "top", pcb_port_id: "pad" },
          ],
        },
        {
          name: "OTHER",
          pointsToConnect: [
            { x: 0, y: 0, layer: "bottom", pointId: "other" },
            { x: 4, y: 0, layer: "bottom", pointId: "remote" },
          ],
        },
      ],
      traces: [
        {
          type: "pcb_trace",
          pcb_trace_id: "fixed_escape",
          connection_name: "GROUND",
          connectsTo: ["escape", "pad"],
          isFixed: true,
          route: [
            { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.08 },
            { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.08 },
            {
              route_type: "via",
              x: 0,
              y: 0,
              from_layer: "top",
              to_layer: "inner1",
            },
            { route_type: "wire", x: 0, y: 0, layer: "inner1", width: 0.08 },
          ],
        },
      ],
    }
    const original = structuredClone(input)
    const solver = new PreprocessSimpleRouteJsonWithoutTraceObstaclesSolver(
      input,
    )
    solver.solve()
    expect(solver.solved, solver.error ?? undefined).toBe(true)
    const output = solver.getOutputSimpleRouteJson()
    expect(output.connections[0]!.pointsToConnect[0]).toEqual({
      x: 0,
      y: 0,
      pointId: "escape",
      layers: allowBlindAndBuriedVias
        ? ["top", "inner1"]
        : ["top", "inner1", "inner2", "bottom"],
    })
    expect(output.connections[0]!.pointsToConnect[1]).toEqual(
      original.connections[0]!.pointsToConnect[1],
    )
    expect(output.connections[1]).toEqual(original.connections[1])
    expect(output.traces).toEqual(original.traces)
    expect(input).toEqual(original)
  }
})
