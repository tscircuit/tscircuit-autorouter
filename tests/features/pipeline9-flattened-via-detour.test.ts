import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline9EffortCleanupSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9EffortCleanupSolver"
import type { HighDensityRoute } from "lib/types/high-density-types"

test("removing the last two vias also removes the doubled-back detour", (): void => {
  const start = { x: 0, y: 0, z: 0, traceThickness: 0.15, pcb_port_id: "a" }
  const end = { x: 2, y: 4, z: 0, traceThickness: 0.15, pcb_port_id: "b" }
  const route: HighDensityRoute = {
    connectionName: "branch",
    traceThickness: 0.15,
    viaDiameter: 0.4,
    route: [
      start,
      { x: 1, y: 1, z: 0 },
      { x: 1, y: 1, z: 1 },
      { x: 3, y: 1, z: 1 },
      { x: 3, y: 1, z: 0 },
      { x: 2, y: 1, z: 0 },
      end,
    ],
    vias: [
      { x: 1, y: 1 },
      { x: 3, y: 1 },
    ],
  }
  const original = structuredClone(route)
  const solver = new Pipeline9EffortCleanupSolver({
    effort: 1,
    config: {
      hdRoutes: [route],
      obstacles: [],
      connMap: new ConnectivityMap({ clock: ["branch"] }),
      colorMap: {},
      defaultViaDiameter: 0.4,
      layerCount: 2,
    },
    getCost: ([trace]) => ({
      vias: trace.vias.length,
      points: trace.route.length,
    }),
    isValid: () => true,
  })
  solver.solve()
  const [result] = solver.getOutput()
  expect(result.vias).toHaveLength(0)
  expect(result.route[0]).toEqual(start)
  expect(result.route.at(-1)).toEqual(end)
  expect(result.route).toHaveLength(3)
  expect(route).toEqual(original)

  // If board validation rejects the shortcut, keep the accepted via reduction.
  const blocked = new Pipeline9EffortCleanupSolver({
    ...solver.params,
    isValid: ([trace]) => trace.route.length === original.route.length,
  })
  blocked.solve()
  const [fallback] = blocked.getOutput()
  expect(fallback.vias).toHaveLength(0)
  expect(fallback.route).toHaveLength(original.route.length)
})
