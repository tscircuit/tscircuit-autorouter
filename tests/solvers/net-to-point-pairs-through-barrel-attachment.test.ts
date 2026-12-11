import { expect, test } from "bun:test"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import type { SimpleRouteJson } from "lib/types"
import { getInitiallyConnectedMapFromSimpleRouteJson } from "lib/utils/get-initially-connected-map-from-simple-route-json"

test("branches reuse the drilled span of a through via in either direction", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    bounds: { minX: -1, minY: -1, maxX: 5, maxY: 2 },
    obstacles: [],
    connections: [
      {
        name: "clock",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pointId: "a", pcb_port_id: "a" },
          { x: 0.1, y: 0, layer: "bottom", pointId: "b", pcb_port_id: "b" },
        ],
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "trunk",
        connection_name: "clock",
        isFixed: true,
        route: [
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
          { route_type: "wire", x: 2, y: 0, layer: "top", width: 0.1 },
          {
            route_type: "via",
            x: 2,
            y: 0,
            from_layer: "top",
            to_layer: "inner1",
          },
          { route_type: "wire", x: 2, y: 0, layer: "inner1", width: 0.1 },
          { route_type: "wire", x: 4, y: 0, layer: "inner1", width: 0.1 },
        ],
      },
    ],
  }
  const cases = [
    { allowBlindAndBuriedVias: false, layers: undefined, canAttach: true },
    { allowBlindAndBuriedVias: true, layers: undefined, canAttach: false },
    {
      allowBlindAndBuriedVias: false,
      layers: ["top", "inner1"],
      canAttach: false,
    },
  ]
  for (const item of cases) {
    for (const reversed of [false, true]) {
      const request = structuredClone(input)
      request.allowBlindAndBuriedVias = item.allowBlindAndBuriedVias
      const via = request.traces![0]!.route[2]!
      if (via.route_type !== "via") throw Error("Expected the saved via")
      via.layers = item.layers
      if (reversed) request.connections[0]!.pointsToConnect.reverse()
      const original = structuredClone(request)
      const solver = new NetToPointPairsSolver(
        request,
        {},
        getInitiallyConnectedMapFromSimpleRouteJson(request),
      )
      solver.solve()
      const output = solver.getNewSimpleRouteJson()
      const attachment = output.connections[0]!.pointsToConnect.find(
        (point): boolean => point.pointId !== "b",
      )
      if (!item.canAttach) {
        expect(attachment).toEqual(input.connections[0]!.pointsToConnect[0])
      } else {
        expect(attachment).toEqual({
          x: 2,
          y: 0,
          layer: "bottom",
          pointId: "trunk:via:2:bottom",
        })
      }
      expect(output.traces).toEqual(original.traces!)
      expect(request).toEqual(original)
    }
  }
})
