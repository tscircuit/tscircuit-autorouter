import { expect, test } from "bun:test"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import { getInitiallyConnectedMapFromSimpleRouteJson } from "lib/utils/get-initially-connected-map-from-simple-route-json"

test("a preloaded net of many pads builds the board connectivity once and still starts at its fixed via", (): void => {
  const pads: Obstacle[] = [0, 3, 6, 9].map((x) => ({
    type: "rect",
    center: { x, y: 0 },
    width: 0.4,
    height: 0.4,
    layers: ["top"],
    connectedTo: [`pad-${x}`, "ground"],
  }))
  let connectivityBuildCount = 0
  const input: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -1, maxX: 10, minY: -1, maxY: 1 },
    // Building the connectivity map is the only reason to read the pads here.
    get obstacles(): Obstacle[] {
      connectivityBuildCount++
      return pads
    },
    connections: [
      {
        name: "ground",
        pointsToConnect: pads.map((pad) => ({
          ...pad.center,
          layer: "top",
          pointId: pad.connectedTo[0],
          pcb_port_id: pad.connectedTo[0],
        })),
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "fixed",
        connection_name: "ground",
        isFixed: true,
        route: [
          { route_type: "wire", x: 0, y: 0, width: 0.1, layer: "top" },
          { route_type: "wire", x: 1, y: 0, width: 0.1, layer: "top" },
          {
            route_type: "via",
            x: 1,
            y: 0,
            from_layer: "top",
            to_layer: "bottom",
          },
        ],
      },
    ],
  }
  const initiallyConnectedMap =
    getInitiallyConnectedMapFromSimpleRouteJson(input)
  connectivityBuildCount = 0

  const solver = new NetToPointPairsSolver(input, {}, initiallyConnectedMap)
  solver.solve()

  const pairEnds = solver.newConnections.map((connection) =>
    connection.pointsToConnect.map((point) => point.x).sort((a, b) => a - b),
  )
  expect(pairEnds.sort((a, b) => a[0]! - b[0]!)).toEqual([
    [1, 3],
    [3, 6],
    [6, 9],
  ])
  expect(connectivityBuildCount).toBe(1)
})
