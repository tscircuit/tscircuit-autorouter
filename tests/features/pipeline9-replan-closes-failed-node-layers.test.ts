import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { replanAroundFailedNode } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/replanAroundFailedNode"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"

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
}

function getMeshNode(id: string, availableZ: number[]): CapacityMeshNode {
  return {
    capacityMeshNodeId: id,
    center: { x: 0, y: 0 },
    width: 1,
    height: 1,
    layer: `z${availableZ.join(",")}`,
    availableZ,
  }
}

function getFailedCrossing(id: string, z: number): NodeWithPortPoints {
  return {
    capacityMeshNodeId: id,
    center: { x: 0, y: 0 },
    width: 1,
    height: 1,
    portPoints: [],
    portPointsInPairs: [
      [
        { x: -0.5, y: 0, z, connectionName: "signal" },
        { x: 0.5, y: 0, z, connectionName: "signal" },
      ],
    ],
  }
}

/** The same board with a saved trace of another net that may not move. */
const srjWithFixedTrace: SimpleRouteJson = {
  ...srj,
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

function createPipeline(
  input: SimpleRouteJson,
): AutoroutingPipelineSolver9_PreloadedTraceGraph {
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input)
  pipeline.capacityNodes = [
    getMeshNode("single", [1]),
    getMeshNode("stacked", [0, 1, 2]),
    getMeshNode("other", [0, 1, 2, 3]),
  ]
  return pipeline
}

test("pipeline9 closes the layers of a node that fails without a layer change and plans again", (): void => {
  const error = "node failed"
  const pipeline = createPipeline(srjWithFixedTrace)
  const budget = pipeline.MAX_ITERATIONS
  pipeline.iterations = 1000
  // A single-layer node with no path for its planned crossing is removed,
  // and the new plan gets the budget of a fresh pass.
  expect(
    replanAroundFailedNode(pipeline, {
      failedNode: getFailedCrossing("single", 1),
      error,
    }),
  ).toEqual({ replanned: true })
  expect(
    pipeline.capacityNodes!.map((node) => node.capacityMeshNodeId),
  ).toEqual(["stacked", "other"])
  expect(pipeline.getCurrentPhase()).toBe("edgeSolver")
  expect(pipeline.MAX_ITERATIONS).toBe(budget + 1000)

  // A multi-layer node keeps its other layers, without layer changes.
  expect(
    replanAroundFailedNode(pipeline, {
      failedNode: getFailedCrossing("stacked", 1),
      error,
    }),
  ).toEqual({ replanned: true })
  expect(
    pipeline.capacityNodes!.map((node) => node.capacityMeshNodeId),
  ).toEqual(["stacked_no_via_z0", "stacked_no_via_z2", "other"])
  // Every re-plan is recorded.
  expect(pipeline.stats.failedNodeReplanCount).toBe(2)
  expect(
    pipeline.failedNodeReplans.map((replan) => replan.capacityMeshNodeId),
  ).toEqual(["single", "stacked"])

  // On a board without fixed copper the failure stays a failure.
  const defaultPipeline = createPipeline(srj)
  expect(
    replanAroundFailedNode(defaultPipeline, {
      failedNode: getFailedCrossing("single", 1),
      error,
    }),
  ).toEqual({ replanned: false, error })
  expect(
    defaultPipeline.capacityNodes!.map((node) => node.capacityMeshNodeId),
  ).toEqual(["single", "stacked", "other"])
})
