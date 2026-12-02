import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib"
import { migrateLegacyObstacleCircuitJsonMetadata } from "lib/testing/utils/migrate-legacy-obstacle-circuit-json-metadata"
import type { SimpleRouteJson } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"
import bugReport from "../../fixtures/bug-reports/bugreport86-40bf8e/bugreport86-40bf8e.json" with {
  type: "json",
}

const srj = migrateLegacyObstacleCircuitJsonMetadata(
  structuredClone(bugReport.simple_route_json) as SimpleRouteJson,
)

const hasPendingPortPointPathing = (
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
): boolean => {
  if (pipeline.failed || pipeline.solved) return false
  return !pipeline.portPointPathingSolver?.solved
}

const stepUntilPortPointPathingSolved = (
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
): void => {
  while (hasPendingPortPointPathing(pipeline)) {
    pipeline.step()
  }
}

const summarizeSingleNodeLayerPairs = (
  node: NodeWithPortPoints,
  context: {
    minViaPadDiameter: number
    targetNodeIds: ReadonlySet<string>
  },
): { layerChanges: number; narrowSingleLayerPairs: number } => {
  let layerChanges = 0
  let narrowSingleLayerPairs = 0
  const minDimension = Math.min(node.width, node.height)
  const isTargetNode = context.targetNodeIds.has(node.capacityMeshNodeId)

  for (const [entryPort, exitPort] of node.portPointsInPairs ?? []) {
    if (entryPort.z !== exitPort.z) {
      layerChanges += 1
      if (!isTargetNode) {
        expect(minDimension).toBeGreaterThanOrEqual(
          context.minViaPadDiameter - 1e-6,
        )
      }
      continue
    }
    if (minDimension < context.minViaPadDiameter - 1e-6) {
      narrowSingleLayerPairs += 1
    }
  }

  return { layerChanges, narrowSingleLayerPairs }
}

test("Pipeline9 port-point pathing does not change layers inside nodes smaller than a via on bugreport86", (): void => {
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(srj),
    {
      cacheProvider: null,
      effort: 1,
    },
  )
  stepUntilPortPointPathingSolved(pipeline)

  expect(pipeline.error).toBeNull()
  expect(pipeline.failed).toBe(false)
  expect(pipeline.portPointPathingSolver?.solved).toBe(true)

  const targetNodeIds = new Set(
    (pipeline.capacityNodes ?? [])
      .filter((node) => node._containsTarget)
      .map((node) => node.capacityMeshNodeId),
  )
  const output = pipeline.portPointPathingSolver!.getOutput()
  const nodeIds = output.nodesWithPortPoints.map(
    (node) => node.capacityMeshNodeId,
  )
  expect(new Set(nodeIds).size).toBe(nodeIds.length)

  let layerChangeCount = 0
  let narrowSingleLayerTraversalCount = 0
  for (const node of output.nodesWithPortPoints) {
    const summary = summarizeSingleNodeLayerPairs(node, {
      minViaPadDiameter: pipeline.viaDiameter,
      targetNodeIds,
    })
    layerChangeCount += summary.layerChanges
    narrowSingleLayerTraversalCount += summary.narrowSingleLayerPairs
  }

  expect(layerChangeCount).toBeGreaterThan(0)
  expect(narrowSingleLayerTraversalCount).toBeGreaterThan(0)
})
