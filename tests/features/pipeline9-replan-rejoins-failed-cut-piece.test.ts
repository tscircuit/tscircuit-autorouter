import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { replanAroundFailedNode } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/replanAroundFailedNode"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"

const srj: SimpleRouteJson = {
  layerCount: 4,
  minTraceWidth: 0.1,
  obstacles: [],
  connections: [
    {
      name: "signal",
      pointsToConnect: [
        { x: -4, y: 0, layer: "top" },
        { x: 4, y: 0, layer: "top" },
      ],
    },
  ],
  bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
  traces: [
    {
      type: "pcb_trace",
      pcb_trace_id: "fixed",
      connection_name: "fixed",
      isFixed: true,
      route: [
        { route_type: "wire", x: -4, y: 4, width: 0.1, layer: "top" },
        { route_type: "wire", x: 4, y: 4, width: 0.1, layer: "top" },
      ],
    },
  ],
}

const whole: CapacityMeshNode = {
  capacityMeshNodeId: "whole",
  center: { x: 0, y: 0 },
  width: 2,
  height: 1,
  layer: "z0,1,2,3",
  availableZ: [0, 1, 2, 3],
}

function getPiece(id: string, centerX: number): CapacityMeshNode {
  return {
    ...whole,
    capacityMeshNodeId: id,
    center: { x: centerX, y: 0 },
    width: 1,
    _uncutNode: whole,
  }
}

test("pipeline9 joins a failed cut piece back into the node it was cut from", (): void => {
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj)
  const other: CapacityMeshNode = {
    ...whole,
    capacityMeshNodeId: "other",
    center: { x: 3, y: 0 },
  }
  pipeline.capacityNodes = [
    getPiece("whole__piece_0", -0.5),
    other,
    getPiece("whole__piece_1", 0.5),
  ]

  // The piece fails a crossing that stays on one layer.
  expect(
    replanAroundFailedNode(pipeline, {
      failedNode: {
        capacityMeshNodeId: "whole__piece_0",
        center: { x: -0.5, y: 0 },
        width: 1,
        height: 1,
        portPoints: [],
        portPointsInPairs: [
          [
            { x: -1, y: 0, z: 0, connectionName: "signal" },
            { x: 0, y: 0, z: 0, connectionName: "signal" },
          ],
        ],
      },
      error: "node failed",
    }),
  ).toEqual({ replanned: true })

  // Both pieces give way to the whole node, which is not cut again.
  expect(pipeline.capacityNodes).toEqual([
    other,
    { ...whole, _isRejoinedCut: true },
  ])
  expect(pipeline.getCurrentPhase()).toBe("edgeSolver")
})
