import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import { loadScenarioBySampleNumber } from "../../scripts/benchmark/scenarios"

test("Pipeline9 force improvement keeps srj19 sample 76 vias clear of foreign BGA pads", async (): Promise<void> => {
  const { scenario } = await loadScenarioBySampleNumber("srj19", 76)
  const pad116 = scenario.obstacles.find((obstacle) =>
    obstacle.connectedTo.includes("pcb_smtpad_116"),
  )!
  expect(pad116).toBeDefined()

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(scenario),
    { cacheProvider: null, effort: 1 },
  )
  solver.solve()

  expect(solver.solved).toBeTrue()
  expect(solver.failed).toBeFalse()

  const forceImprovedBga013Routes =
    solver.highDensityForceImproveSolver
      ?.getOutput()
      .filter((route) =>
        (route.rootConnectionName ?? route.connectionName).includes(
          "bga_conn_013",
        ),
      ) ?? []
  expect(forceImprovedBga013Routes.length).toBeGreaterThan(0)

  for (const route of forceImprovedBga013Routes) {
    for (const via of route.vias) {
      const distanceToPad116 = getSegmentToObstacleDistance({
        start: via,
        end: via,
        obstacle: pad116,
      })
      expect(distanceToPad116 - route.viaDiameter / 2).toBeGreaterThanOrEqual(
        0.1 - 1e-6,
      )
    }
  }

  const { errors } = evaluateRelaxedDrc({
    inputSrj: scenario,
    srjWithPointPairs: solver.srjWithPointPairs!,
    routedTraces: solver.getOutputSimplifiedPcbTraces(),
  })
  expect(errors).toHaveLength(0)
})
