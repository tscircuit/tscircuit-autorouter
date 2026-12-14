import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("power expansion receives the physical outline and declared clearance before any repair", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.15,
    minBoardEdgeClearance: 0.25,
    bounds: { minX: 0, minY: 0, maxX: 8, maxY: 8 },
    outline: [
      { x: 0, y: 0 },
      { x: 8, y: 0 },
      { x: 8, y: 8 },
      { x: 4, y: 3 },
      { x: 0, y: 8 },
    ],
    connections: [],
    obstacles: [],
  }
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj)
  pipeline.getNewTracesBeforePowerExpansion = () => []
  pipeline.getUpdatedPreloadedTraces = () => []
  expect(pipeline.pipeline9JointDrcRepairSolver).toBeUndefined()
  const expansion = pipeline.pipelineDef.find(
    (step) => step.solverName === "powerTraceExpansionSolver",
  )!
  expect(expansion.getConstructorParams(pipeline)[0]).toMatchObject({
    boardOutline: srj.outline,
    minBoardEdgeClearance: 0.25,
  })
})
