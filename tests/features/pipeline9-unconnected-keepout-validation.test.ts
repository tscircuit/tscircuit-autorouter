import { expect, test } from "bun:test"
import { createPipeline9FixedCopperDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9FixedCopperDrcEvaluator"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("final validation retains keepouts without net ownership and respects their layer", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    defaultObstacleMargin: 0.4,
    minViaEdgeToPadEdgeClearance: 0.1,
    minPadEdgeToPadEdgeClearance: 0.1,
    minTraceToPadEdgeClearance: 0.1,
    bounds: { minX: -3, maxX: 3, minY: -2, maxY: 2 },
    obstacles: [
      {
        type: "rect",
        obstacleId: "connector_mechanism",
        center: { x: 0, y: 0 },
        width: 1,
        height: 2,
        layers: ["top"],
        connectedTo: [],
      },
      {
        type: "rect",
        obstacleId: "package_fanout_reservation",
        componentId: "package",
        isFanoutSourceKeepout: true,
        center: { x: 0, y: 0 },
        width: 5,
        height: 3,
        layers: ["top", "bottom"],
        connectedTo: [],
      },
    ],
    connections: [
      {
        name: "command",
        pointsToConnect: [
          { x: -2, y: 0, layer: "top" },
          { x: 2, y: 0, layer: "top" },
        ],
      },
    ],
  }
  const crossing: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "command",
    connection_name: "command",
    route: [
      { route_type: "wire", x: -2, y: 0, layer: "top", width: 0.1 },
      { route_type: "wire", x: 2, y: 0, layer: "top", width: 0.1 },
    ],
  }
  const evaluate = createPipeline9FixedCopperDrcEvaluator({
    inputSrj: input,
    srjWithPointPairs: input,
    representedPadObstacleIndexes: new Set(),
  })
  expect(evaluate([crossing])).toMatchObject([
    {
      type: "pcb_trace_error",
      pcb_trace_id: "command",
      pcb_obstacle_id: "connector_mechanism",
    },
  ])
  const underneath: SimplifiedPcbTrace = {
    ...crossing,
    route: [
      { route_type: "wire", x: -2, y: 0, layer: "bottom", width: 0.1 },
      { route_type: "wire", x: 2, y: 0, layer: "bottom", width: 0.1 },
    ],
  }
  expect(evaluate([underneath])).toEqual([])
  expect(evaluate([crossing])).toHaveLength(1)
  const above = {
    ...crossing,
    route: crossing.route.map((point) => ({ ...point, y: 1.2 })),
  }
  expect(evaluate([above])).toEqual([])
  const tooClose = {
    ...crossing,
    route: crossing.route.map((point) => ({ ...point, y: 1.14 })),
  }
  expect(evaluate([tooClose])).toHaveLength(1)
  const beside: SimplifiedPcbTrace = {
    ...crossing,
    route: [
      { route_type: "wire", x: 0.8, y: 0, layer: "top", width: 0.1 },
      {
        route_type: "via",
        x: 0.8,
        y: 0,
        from_layer: "top",
        to_layer: "bottom",
        via_diameter: 0.3,
        via_hole_diameter: 0.15,
      },
      { route_type: "wire", x: 0.8, y: 1.6, layer: "bottom", width: 0.1 },
    ],
  }
  expect(evaluate([beside])).toEqual([])
  const crowdedVia = {
    ...beside,
    route: beside.route.map((point) => ({ ...point, x: 0.74 })),
  }
  expect(evaluate([crowdedVia])).toHaveLength(1)
})
