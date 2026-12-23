import { expect, test } from "bun:test"
import { ConnectivityMap } from "connectivity-map"
import { MultipleHighDensityRouteStitchSolver } from "lib/solvers/RouteStitchingSolver/MultipleHighDensityRouteStitchSolver"
import type { SimpleRouteConnection } from "lib/types"
import type { HighDensityIntraNodeRoute } from "lib/types/high-density-types"

const roundedPointHash = (p: { x: number; y: number; z: number }) =>
  `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}`

const makeRoute = (
  connectionName: string,
  x1: number,
  x2: number,
): HighDensityIntraNodeRoute => ({
  connectionName,
  rootConnectionName: connectionName,
  traceThickness: 0.15,
  viaDiameter: 0.3,
  route: [
    { x: x1, y: 0, z: 0 },
    { x: x2, y: 0, z: 0 },
  ],
  vias: [],
  jumpers: [],
})

const makeConnection = (
  name: string,
  x1: number,
  x2: number,
): SimpleRouteConnection =>
  ({
    name,
    pointsToConnect: [
      { x: x1, y: 0, layer: "top" },
      { x: x2, y: 0, layer: "top" },
    ],
  }) as SimpleRouteConnection

const getLegacyNetRouteIndexes = (
  hdRoutes: HighDensityIntraNodeRoute[],
): number[][] => {
  const connectivityMap = new ConnectivityMap({})
  connectivityMap.addConnections(
    hdRoutes.map((route, index) => [
      `route_island_${index}`,
      `${route.connectionName}:${roundedPointHash(route.route[0]!)}`,
      `${route.connectionName}:${roundedPointHash(route.route.at(-1)!)}`,
    ]),
  )
  const uniqueNets = Array.from(
    new Set(Object.values(connectivityMap.idToNetMap)),
  )
  return uniqueNets.map((netName) => {
    const netMembers = connectivityMap.getIdsConnectedToNet(netName)
    return hdRoutes
      .map((_, index) => index)
      .filter((index) => netMembers.includes(`route_island_${index}`))
  })
}

test("groups chained route islands into one unsolved route per net", () => {
  const hdRoutes = [
    makeRoute("conn_A", 0, 1),
    makeRoute("conn_A", 1, 2),
    makeRoute("conn_A", 2, 3),
    makeRoute("conn_B", 10, 11),
  ]
  const solver = new MultipleHighDensityRouteStitchSolver({
    connections: [
      makeConnection("conn_A", 0, 3),
      makeConnection("conn_B", 10, 11),
    ],
    hdRoutes,
    layerCount: 2,
  })

  expect(solver.unsolvedRoutes.map((route) => route.connectionName)).toEqual([
    "conn_A",
    "conn_B",
  ])
  expect(solver.unsolvedRoutes[0]!.hdRoutes).toHaveLength(3)
  expect(solver.unsolvedRoutes[0]!.start).toMatchObject({ x: 0, z: 0 })
  expect(solver.unsolvedRoutes[0]!.end).toMatchObject({ x: 3, z: 0 })
  expect(solver.unsolvedRoutes[1]!.hdRoutes).toHaveLength(1)
})

test("matches legacy ConnectivityMap grouping and net order", () => {
  const hdRoutes = [
    makeRoute("conn_0", 0, 1),
    makeRoute("conn_0", 1, 2),
    makeRoute("conn_0", 2, 3),
    makeRoute("conn_1", 10, 11),
    makeRoute("conn_0", 20, 21),
    makeRoute("conn_0", 21, 0),
  ]
  const connections = [
    makeConnection("conn_0", 20, 3),
    makeConnection("conn_1", 10, 11),
  ]
  const solver = new MultipleHighDensityRouteStitchSolver({
    connections,
    hdRoutes,
    layerCount: 2,
  })

  const legacyNetRouteIndexes = getLegacyNetRouteIndexes(hdRoutes)
  const actualNetRouteIndexes = solver.unsolvedRoutes.map((unsolvedRoute) =>
    unsolvedRoute.hdRoutes.map((route) => hdRoutes.indexOf(route)),
  )
  expect(actualNetRouteIndexes).toEqual(legacyNetRouteIndexes)
  expect(actualNetRouteIndexes).toEqual([[0, 1, 2, 4, 5], [3]])
})
