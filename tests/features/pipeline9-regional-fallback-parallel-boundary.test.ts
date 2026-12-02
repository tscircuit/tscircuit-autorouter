import { expect, test } from "bun:test"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import { createRegionalFallbackProblem } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/pipeline9RegionalFallback"
import type { NodeWithPortPoints } from "lib/types/high-density-types"

test("preserves a trace segment along a rounded regional boundary", () => {
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "repair",
    center: { x: 16.54, y: 5.349999999999984 },
    width: 0.858,
    height: 0.858,
    availableZ: [0],
    portPoints: [],
  }
  const trace: PreloadedHighDensityRoute = {
    connectionName: "address",
    preloadedTraceIndex: 0,
    preloadedRouteIndex: 0,
    traceThickness: 0.121,
    viaDiameter: 0.28,
    route: [
      { x: 16.954, y: 5.779, z: 0 },
      { x: 16.932, y: 5.779, z: 0 },
    ],
    vias: [],
  }
  const section = createRegionalFallbackProblem(node, [trace])
    .fixedRouteSectionsByConnectionName.get(trace.connectionName)
  expect(section?.start.point).toEqual(trace.route[0])
  expect(section?.end.point).toEqual(trace.route[1])

  const outside = {
    ...trace,
    route: trace.route.map((point) => ({ ...point, y: 5.78 })),
  }
  const outsideProblem = createRegionalFallbackProblem(node, [outside])
  expect(outsideProblem.fixedRouteSectionsByConnectionName.size).toBe(0)
})
