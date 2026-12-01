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

test("pipeline9 cuts a no-via node along the fixed copper of each layer", (): void => {
  // Two fixed wires on inner1 run through the node 0.5 mm apart. No through
  // via fits anywhere between them, so the node becomes one node per layer.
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

  // Layers without fixed copper stay whole.
  for (const z of [0, 2, 3]) {
    expect(nodes.filter((piece) => piece.availableZ[0] === z)).toHaveLength(1)
  }
  // On inner1 a trace entering from below cannot leave above: the pieces
  // that hold the two wires separate the open strips and admit no other net.
  const inner1Pieces = nodes
    .filter((piece) => piece.availableZ[0] === 1)
    .sort((a, b) => a.center.y - b.center.y)
  expect(inner1Pieces.every((piece) => piece.width === 2)).toBe(true)
  expect(
    inner1Pieces.map((piece) => blockedNodeIds.has(piece.capacityMeshNodeId)),
  ).toEqual([false, true, false, true, false])
})
