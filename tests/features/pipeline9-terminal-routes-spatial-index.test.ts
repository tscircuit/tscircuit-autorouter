import { expect, spyOn, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import { preparePreloadedTerminalRoutes } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/pipeline9TerminalRoutes"
import type { Obstacle } from "lib/types/srj-types"

function buildTerminalPadFixture(
  padCount: number,
  routeCount: number,
): {
  obstacles: Obstacle[]
  fixedHdRoutes: PreloadedHighDensityRoute[]
  connMap: ConnectivityMap
} {
  const netMap: Record<string, string[]> = {}
  const obstacles: Obstacle[] = []
  for (let i = 0; i < padCount; i++) {
    const netId = `net_${i}`
    const padId = `pad_${i}`
    const connName = `conn_${i}`
    netMap[netId] = [padId, connName]
    obstacles.push({
      type: "rect",
      layers: ["top"],
      center: { x: i * 5, y: 0 },
      width: 1,
      height: 1,
      connectedTo: [padId],
    })
  }
  const fixedHdRoutes: PreloadedHighDensityRoute[] = []
  for (let i = 0; i < routeCount; i++) {
    const startsInPad = i % 2 === 0
    const x0 = startsInPad ? i * 5 : i * 5 + 2.5
    fixedHdRoutes.push({
      connectionName: `conn_${i}`,
      rootConnectionName: `net_${i}`,
      traceThickness: 0.15,
      viaDiameter: 0.3,
      route: [
        { x: x0, y: 0, z: 0 },
        { x: x0 + 1, y: 0, z: 0 },
      ],
      vias: [],
      preloadedTraceIndex: i,
      preloadedRouteIndex: 0,
    })
  }
  fixedHdRoutes.push({
    connectionName: "conn_wrong_layer",
    rootConnectionName: "net_0",
    traceThickness: 0.15,
    viaDiameter: 0.3,
    route: [
      { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: 1 },
    ],
    vias: [],
    preloadedTraceIndex: routeCount,
    preloadedRouteIndex: 0,
  })
  return {
    obstacles,
    fixedHdRoutes,
    connMap: new ConnectivityMap(netMap),
  }
}

test("preparePreloadedTerminalRoutes uses spatial pad lookup while preserving exact terminal route trimming", (): void => {
  const { obstacles, fixedHdRoutes, connMap } = buildTerminalPadFixture(
    400,
    120,
  )
  const areConnectedSpy = spyOn(connMap, "areIdsConnected")
  try {
    const prepared = preparePreloadedTerminalRoutes({
      fixedHdRoutes,
      nodePortPoints: [],
      obstacles,
      connMap,
      layerCount: 4,
    })
    expect(prepared.length).toBe(fixedHdRoutes.length)
    for (let i = 0; i < 120; i++) {
      expect(prepared[i]!.route.length).toBe(2)
      expect(prepared[i]!.connectionName).toBe(`conn_${i}`)
    }
    expect(prepared[120]!.connectionName).toBe("conn_wrong_layer")
    // With O(routes * obstacles) scanning this would exceed 40,000 calls.
    expect(areConnectedSpy.mock.calls.length).toBeLessThan(200)
  } finally {
    areConnectedSpy.mockRestore()
  }
})
