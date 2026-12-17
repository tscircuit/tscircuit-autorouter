import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { applyFixedRouteReplacementsToPreloadedTraces } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/applyFixedRouteReplacementsToPreloadedTraces"
import { convertPreloadedTraceToHdRoutes } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import type { SimplifiedPcbTrace } from "lib/types"

test("rebuilding a supplied tapered trace retains the adjoining wire widths when its via moves", (): void => {
  const trace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "power",
    connection_name: "power",
    route: [
      { route_type: "wire", x: -2, y: 0, layer: "top", width: 0.2 },
      { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.2 },
      { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.8 },
      { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.8 },
      {
        route_type: "via",
        x: 0,
        y: 0,
        from_layer: "top",
        to_layer: "bottom",
        via_diameter: 0.3,
        via_hole_diameter: 0.15,
      },
      { route_type: "wire", x: 0, y: 0, layer: "bottom", width: 0.2 },
      { route_type: "wire", x: 1, y: 0, layer: "bottom", width: 0.2 },
    ],
  }
  const original = structuredClone(trace)
  const connMap = new ConnectivityMap({})
  connMap.addConnections([["power"]])
  const routes = convertPreloadedTraceToHdRoutes(trace, 0, 2, 0.3, connMap)
  const originalRoutes = structuredClone(routes)
  const viaRoute = routes.find((route) => route.vias.length === 1)!
  const movedVia = { x: 0.25, y: 0.25 }
  const updatedRoutes = routes.map((route) =>
    route === viaRoute
      ? {
          ...route,
          vias: [movedVia],
          route: [
            route.route[0]!,
            { ...movedVia, z: 0 },
            { ...movedVia, z: 1 },
            route.route[1]!,
          ],
        }
      : route,
  )
  const result = applyFixedRouteReplacementsToPreloadedTraces({
    originalTraces: [trace],
    originalFixedRoutes: routes,
    updatedFixedRoutes: updatedRoutes,
    replacedConnectionNames: new Set([viaRoute.connectionName]),
    layerCount: 2,
    defaultViaHoleDiameter: 0.15,
    obstacles: [],
    connMap,
  })
  const wires = result.updatedPreloadedTraces[0]!.route.filter(
    (point) => point.route_type === "wire",
  )
  expect(wires.find((point) => point.x === -2)?.width).toBe(0.2)
  expect(wires.find((point) => point.x === 1)?.width).toBe(0.2)
  expect(
    wires.filter((point) => point.x === movedVia.x && point.y === movedVia.y),
  ).toEqual([
    { ...movedVia, route_type: "wire", layer: "top", width: 0.8 },
    { ...movedVia, route_type: "wire", layer: "bottom", width: 0.2 },
  ])
  expect(wires.every((point) => point.width >= 0.2)).toBe(true)
  expect(trace).toEqual(original)
  expect(routes).toEqual(originalRoutes)
})
