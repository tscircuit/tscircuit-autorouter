import { expect, test } from "bun:test"
import { cutNodesAlongFixedCopper } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/cutNodesAlongFixedCopper"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

function getFixedInner1Wire(
  name: string,
  y: number,
): NonNullable<SimpleRouteJson["traces"]>[number] {
  return {
    type: "pcb_trace",
    pcb_trace_id: name,
    connection_name: name,
    isFixed: true,
    route: [
      { route_type: "wire", x: -3, y, width: 0.1, layer: "inner1" },
      { route_type: "wire", x: 3, y, width: 0.1, layer: "inner1" },
    ],
  }
}

test("pipeline9 keeps a node whole where fixed copper leaves no via site", (): void => {
  // Two fixed wires on inner1 run through the node 0.5 mm apart. No through
  // via fits anywhere between them, but traces still pass on the other
  // layers, so the cut leaves the node alone until a plan puts a via there.
  const srj: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.08,
    minViaDiameter: 0.35,
    minTraceToPadEdgeClearance: 0.1,
    obstacles: [],
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 0, y: -4, layer: "top" },
          { x: 0, y: 4, layer: "top" },
        ],
      },
    ],
    traces: [
      getFixedInner1Wire("lane_a", 0.25),
      getFixedInner1Wire("lane_b", -0.25),
    ],
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
  }
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "node",
    center: { x: 0, y: 0 },
    width: 2,
    height: 1,
    layer: "z0,1,2,3",
    availableZ: [0, 1, 2, 3],
  }

  const { nodes, blockedNodeIds } = cutNodesAlongFixedCopper({
    nodes: [node],
    srj,
    connMap: getConnectivityMapFromSimpleRouteJson(srj),
    traceWidth: 0.08,
    viaDiameter: 0.35,
  })

  expect(nodes).toEqual([node])
  expect(blockedNodeIds.size).toBe(0)
})
