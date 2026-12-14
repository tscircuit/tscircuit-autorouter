import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline9EffortCleanupSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9EffortCleanupSolver"

test("width refinement preserves clearance even when no board repair ran", () => {
  const route = {
    connectionName: "signal",
    traceThickness: 0.2,
    viaDiameter: 0.4,
    route: [
      { x: 0.5, y: 1, z: 0 },
      { x: 0.5, y: 2, z: 0 },
    ],
    vias: [],
  }
  for (const width of [0.4, 0.8]) {
    const solver = new Pipeline9EffortCleanupSolver({
      effort: 1,
      config: {
        hdRoutes: [route],
        obstacles: [],
        layerCount: 2,
        colorMap: {},
        connMap: new ConnectivityMap({}),
        defaultViaDiameter: 0.4,
      },
      getCost: () => ({ vias: 0, points: 2 }),
      refineTraceWidths: (routes) =>
        routes.map((r) => ({ ...r, traceThickness: width })),
      // Copper must remain 0.2 mm inside the vertical board edge at x=0.
      isValid: (routes) =>
        routes.every((r) => 0.5 - r.traceThickness / 2 >= 0.2),
    })
    solver.solve()
    expect(solver.getOutput()[0]!.traceThickness).toBe(
      width === 0.4 ? 0.4 : 0.2,
    )
  }
})
