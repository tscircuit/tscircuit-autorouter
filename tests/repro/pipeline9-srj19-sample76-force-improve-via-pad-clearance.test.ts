import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import { loadScenarioBySampleNumber } from "../../scripts/benchmark/scenarios"

type SquarePad = {
  x: number
  y: number
  size: number
}

const getViaToSquarePadGap = (
  via: { x: number; y: number; diameter: number },
  pad: SquarePad,
): number => {
  const halfSize = pad.size / 2
  const dx = Math.max(pad.x - halfSize - via.x, 0, via.x - (pad.x + halfSize))
  const dy = Math.max(pad.y - halfSize - via.y, 0, via.y - (pad.y + halfSize))
  return Math.hypot(dx, dy) - via.diameter / 2
}

test("Pipeline9 force improvement keeps srj19 sample 76 vias clear of foreign BGA pads", async (): Promise<void> => {
  const { scenario } = await loadScenarioBySampleNumber("srj19", 76)
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(scenario),
    { cacheProvider: null, effort: 1 },
  )
  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)

  // Foreign BGA pad pcb_smtpad_116 sits at (0.8, -4) with a 0.36 mm body.
  const foreignPad: SquarePad = { x: 0.8, y: -4, size: 0.36 }
  const outputRoutes = solver.highDensityForceImproveSolver!.getOutput()
  for (const route of outputRoutes) {
    if (route.rootConnectionName !== "bga_conn_013") continue
    for (const via of route.vias) {
      const gap = getViaToSquarePadGap(
        { x: via.x, y: via.y, diameter: route.viaDiameter },
        foreignPad,
      )
      expect(gap).toBeGreaterThanOrEqual(0.1)
    }
  }

  const { errors } = evaluateRelaxedDrc({
    inputSrj: scenario,
    srjWithPointPairs: solver.srjWithPointPairs!,
    routedTraces: solver.getOutputSimplifiedPcbTraces(),
  })
  expect(errors).toEqual([])
})
