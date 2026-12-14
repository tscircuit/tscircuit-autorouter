import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("power expansion uses board bounds for an empty outline even when bypassed", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    minBoardEdgeClearance: 0.2,
    bounds: { minX: 0, minY: 0, maxX: 5, maxY: 4 },
    outline: [],
    connections: [],
    obstacles: [],
  }
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj)
  pipeline.getNewTracesBeforePowerExpansion = () => []
  pipeline.getUpdatedPreloadedTraces = () => []
  pipeline.currentPipelineStepIndex = pipeline.pipelineDef.findIndex(
    (step) => step.solverName === "powerTraceExpansionSolver",
  )
  pipeline.step()
  const expansion = pipeline.powerTraceExpansionSolver!
  expect(expansion.solved).toBeTrue()
  expect(expansion.inputSrj.boardOutline).toBeUndefined()
  expect(expansion.inputSrj.bounds).toEqual(srj.bounds)
  expect(expansion.inputSrj.minBoardEdgeClearance).toBe(0.2)
  expect(expansion.getOutput()).toEqual([])
})
