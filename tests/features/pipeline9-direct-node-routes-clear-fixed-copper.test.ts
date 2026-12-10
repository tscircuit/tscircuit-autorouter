import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { getPipeline9DirectNodeRoutes } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getPipeline9DirectNodeRoutes"
import type { Obstacle } from "lib/types"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"

/** Top-layer balls of another net at the four corners of the node. */
const pads: Obstacle[] = [
  [-0.4, -0.4],
  [0.4, -0.4],
  [-0.4, 0.4],
  [0.4, 0.4],
].map(([x, y]) => ({
  type: "rect",
  layers: ["top"],
  center: { x: x!, y: y! },
  width: 0.28,
  height: 0.28,
  connectedTo: ["gnd"],
}))

/** "a" runs straight across on the top layer, "b" drops to the bottom layer. */
const node: NodeWithPortPoints = {
  capacityMeshNodeId: "node",
  center: { x: 0, y: 0 },
  width: 1,
  height: 1,
  portPoints: [],
  portPointsInPairs: [
    [
      { x: -0.5, y: 0, z: 0, connectionName: "a" },
      { x: 0.5, y: 0, z: 0, connectionName: "a" },
    ],
    [
      { x: 0, y: -0.5, z: 0, connectionName: "b" },
      { x: 0, y: 0.5, z: 1, connectionName: "b" },
    ],
  ],
}

const params = {
  node,
  nearbyObstacles: pads,
  connMap: new ConnectivityMap({}),
  traceWidth: 0.1,
  viaDiameter: 0.3,
  clearance: 0.1,
  viaToPadClearance: 0.1,
  layerCount: 2,
  allowBlindAndBuriedVias: false,
}

test("pipeline9 direct node routes clear pads and immutable copper, or give none", (): void => {
  const routes = getPipeline9DirectNodeRoutes({ ...params, nearbyRoutes: [] })

  expect(routes).toBeDefined()
  const routeA = routes!.find((route) => route.connectionName === "a")!
  const routeB = routes!.find((route) => route.connectionName === "b")!
  expect(routeA.route).toEqual([
    { x: -0.5, y: 0, z: 0 },
    { x: 0.5, y: 0, z: 0 },
  ])
  // "b" changes layer between the balls, below the clearance of "a".
  expect(routeB.vias).toHaveLength(1)
  const via = routeB.vias[0]!
  expect(Math.abs(via.x)).toBeLessThan(1e-9)
  expect(via.y).toBeLessThanOrEqual(-(0.15 + 0.1 + 0.05))
  for (const pad of pads) {
    expect(
      getSegmentToObstacleDistance({ start: via, end: via, obstacle: pad }),
    ).toBeGreaterThanOrEqual(0.15 + 0.1)
  }

  // Immutable copper of another net on the top layer along the path of "a"
  // leaves no straight route for it.
  const fixedRoute: HighDensityRoute = {
    connectionName: "fixed",
    traceThickness: 0.1,
    viaDiameter: 0.3,
    route: [
      { x: -1, y: 0.1, z: 0 },
      { x: 1, y: 0.1, z: 0 },
    ],
    vias: [],
  }
  expect(
    getPipeline9DirectNodeRoutes({ ...params, nearbyRoutes: [fixedRoute] }),
  ).toBeUndefined()
})
