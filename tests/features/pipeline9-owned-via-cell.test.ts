import { expect, test } from "bun:test"
import { createViaSiteSampler } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createViaSiteSampler"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("a native via remains usable without space for a second drill", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.089,
    minViaDiameter: 0.4,
    minTraceToPadEdgeClearance: 0.0889,
    minViaEdgeToPadEdgeClearance: 0.0889,
    bounds: { minX: -3, maxX: 3, minY: -3, maxY: 3 },
    obstacles: [],
    connections: [
      {
        name: "clock",
        pointsToConnect: [
          { x: -1, y: 0, layer: "top" },
          { x: 1, y: 0, layer: "bottom" },
        ],
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "existing",
        connection_name: "clock",
        isFixed: true,
        route: [
          { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.089 },
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.089 },
          {
            route_type: "via",
            x: 0,
            y: 0,
            from_layer: "top",
            to_layer: "bottom",
            via_diameter: 0.4,
          },
          { route_type: "wire", x: 0, y: 0, layer: "bottom", width: 0.089 },
          { route_type: "wire", x: 1, y: 0, layer: "bottom", width: 0.089 },
        ],
      },
    ],
  }
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "via",
    center: { x: 0, y: 0 },
    width: 0.4,
    height: 0.4,
    availableZ: [0, 1, 2, 3],
    layer: "z0,1,2,3",
  }
  const original = structuredClone(input)
  const sample = createViaSiteSampler({
    srj: input,
    connMap: getConnectivityMapFromSimpleRouteJson(input),
    viaDiameter: 0.4,
  })
  expect(sample(node)).toBeUndefined()
  expect(sample({ ...node, center: { x: 0.3, y: 0 } })).toBeDefined()
  expect(sample({ ...node, width: 1, height: 1 })).toBeDefined()
  const otherNet = {
    ...input,
    connections: [{ name: "other", pointsToConnect: [] }],
  }
  expect(
    createViaSiteSampler({
      srj: otherNet,
      connMap: getConnectivityMapFromSimpleRouteJson(otherNet),
      viaDiameter: 0.4,
    })(node),
  ).toBeDefined()
  const smallerVia = structuredClone(input)
  const via = smallerVia.traces![0]!.route[2]!
  if (via.route_type !== "via") throw Error("Expected the existing via")
  via.via_diameter = 0.3
  expect(
    createViaSiteSampler({
      srj: smallerVia,
      connMap: getConnectivityMapFromSimpleRouteJson(smallerVia),
      viaDiameter: 0.4,
    })(node),
  ).toBeDefined()
  expect(input).toEqual(original)
})
