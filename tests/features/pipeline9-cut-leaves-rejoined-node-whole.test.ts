import { expect, test } from "bun:test"
import { cutNodesAlongFixedCopper } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/cutNodesAlongFixedCopper"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("pipeline9 does not cut a node again after joining its pieces back", (): void => {
  // A fixed wire on inner1 runs through the lower half of the node, so
  // through vias only fit in the upper half.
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
      {
        type: "pcb_trace",
        pcb_trace_id: "lane",
        connection_name: "lane",
        isFixed: true,
        route: [
          { route_type: "wire", x: -3, y: -0.6, width: 0.1, layer: "inner1" },
          { route_type: "wire", x: 3, y: -0.6, width: 0.1, layer: "inner1" },
        ],
      },
    ],
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
  }
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "node",
    center: { x: 0, y: 0 },
    width: 2,
    height: 2,
    layer: "z0,1,2,3",
    availableZ: [0, 1, 2, 3],
  }
  const cutParams = {
    srj,
    connMap: getConnectivityMapFromSimpleRouteJson(srj),
    traceWidth: 0.08,
    viaDiameter: 0.35,
  }

  // Every piece remembers the node it was cut from.
  const pieces = cutNodesAlongFixedCopper({ ...cutParams, nodes: [node] }).nodes
  expect(pieces.length).toBeGreaterThan(1)
  for (const piece of pieces) expect(piece._uncutNode).toBe(node)

  const rejoinedNode: CapacityMeshNode = { ...node, _isRejoinedCut: true }
  expect(
    cutNodesAlongFixedCopper({ ...cutParams, nodes: [rejoinedNode] }).nodes,
  ).toEqual([rejoinedNode])
})
