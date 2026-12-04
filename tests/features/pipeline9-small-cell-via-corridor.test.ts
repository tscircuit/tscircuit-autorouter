import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { getSvgFromGraphicsObject, type GraphicsObject } from "graphics-debug"
import { Pipeline9HighDensitySolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensitySolver"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import type { NodeWithPortPoints } from "lib/types/high-density-types"
import { createRectFromCapacityNode } from "lib/utils/createRectFromCapacityNode"
import { minimumDistanceBetweenSegments } from "lib/utils/minimumDistanceBetweenSegments"

test("small cells resolve a legal same-layer channel between fixed through barrels", async (): Promise<void> => {
  // Captured H616 N0048 cell translated to the origin. XY is board-world mm,
  // +X right and +Y up. Its bottom route has 0.02mm of centerline freedom.
  const start = {
    x: -0.045068984588297,
    y: 0.15,
    z: 3,
    connectionName: "signal",
  }
  const end = { x: 0, y: -0.15, z: 3, connectionName: "signal" }
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "small-bottom-cell",
    center: { x: 0, y: 0 },
    width: 0.3,
    height: 0.3,
    availableZ: [3],
    portPoints: [start, end],
    portPointsInPairs: [[start, end]],
  }
  const fixed: PreloadedHighDensityRoute[] = [-0.325, 0.325].map(
    (x, index) => ({
      connectionName: `barrel-${index}`,
      rootConnectionName: `foreign-${index}`,
      isFixed: true,
      preloadedTraceIndex: index,
      preloadedRouteIndex: 0,
      traceThickness: 0.08,
      viaDiameter: 0.35,
      route: [
        { x, y: 0, z: 0 },
        { x, y: 0, z: 3 },
      ],
      vias: [{ x, y: 0 }],
    }),
  )
  const original = structuredClone(fixed)
  const solver = new Pipeline9HighDensitySolver({
    nodePortPoints: [node],
    fixedHdRoutes: fixed,
    connMap: new ConnectivityMap({
      signal: ["signal"],
      "foreign-0": ["barrel-0"],
      "foreign-1": ["barrel-1"],
    }),
    obstacles: [],
    layerCount: 4,
    viaDiameter: 0.35,
    viaHoleDiameter: 0.15,
    traceWidth: 0.08,
    obstacleMargin: 0.1,
    effort: 1,
    includeBoardObstacles: true,
    enableRegionalFallback: false,
  })
  solver.solve()
  expect(solver.solved).toBeTrue()
  expect(solver.error).toBeNull()
  expect(solver.stats.fallbackNodeCount).toBe(0)
  expect(fixed).toEqual(original)
  expect(solver.routes).toHaveLength(1)
  const route = solver.routes[0]!
  expect(route.route[0]).toMatchObject(start)
  expect(route.route.at(-1)).toMatchObject(end)
  expect(route.vias).toHaveLength(0)
  expect(route.route.every((point) => point.z === 3)).toBeTrue()
  for (const barrel of fixed) {
    for (let index = 1; index < route.route.length; index++) {
      expect(
        minimumDistanceBetweenSegments(
          route.route[index - 1]!,
          route.route[index]!,
          barrel.route[0]!,
          barrel.route[0]!,
        ),
      ).toBeGreaterThanOrEqual(0.175 + 0.04 + 0.1 - 1e-9)
    }
  }
  const graphics: GraphicsObject = {
    coordinateSystem: "cartesian",
    rects: [
      {
        ...createRectFromCapacityNode(
          { ...node, layer: "z3", availableZ: [3] },
          { rectMargin: 0.001, zOffset: 0 },
        ),
        label: undefined,
      },
    ],
    lines: [
      {
        points: route.route,
        strokeWidth: 0.08,
        strokeColor: "#2563eb",
        strokeDash: [0.02, 0.01],
        layer: "z3",
      },
    ],
    circles: fixed.flatMap((barrel) => [
      {
        center: barrel.route[0]!,
        radius: 0.175,
        fill: "#2563eb",
        layer: "z0,1,2,3",
      },
      {
        center: barrel.route[0]!,
        radius: 0.075,
        fill: "white",
        layer: "z0,1,2,3",
      },
    ]),
  }
  await expect(
    getSvgFromGraphicsObject(graphics, {
      backgroundColor: "white",
      svgWidth: 900,
      svgHeight: 650,
    }),
  ).toMatchSvgSnapshot(import.meta.path)
})
