import { expect, test } from "bun:test"
import { checkPcbCopperOverKeepout } from "@tscircuit/checks"
import { pointToBoxDistance } from "@tscircuit/math-utils"
import type { PcbVia } from "circuit-json"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import type { SimpleRouteJson } from "lib/types"
import srjJson from "../../fixtures/bug-reports/pipeline9-via-keepout/pipeline9-via-keepout.srj.json" with {
  type: "json",
}

test("Pipeline9 routes traces through an isViaKeepout obstacle while keeping vias outside it", (): void => {
  const input = structuredClone(srjJson) as SimpleRouteJson
  const keepout = input.obstacles.find((obstacle) => obstacle.isViaKeepout)!
  expect(keepout).toBeDefined()

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)

  const outputSrj = solver.getOutputSimpleRouteJson()
  expect(
    outputSrj.obstacles.some(
      (obstacle) =>
        obstacle.obstacleId === keepout.obstacleId && obstacle.isViaKeepout,
    ),
  ).toBe(true)

  const routedTraces = solver.getOutputSimplifiedPcbTraces()
  expect(routedTraces.length).toBe(input.connections.length)

  const hasWireInsideKeepout = routedTraces.some((trace) =>
    trace.route.some(
      (point) =>
        point.route_type === "wire" &&
        Math.abs(point.x - keepout.center.x) < keepout.width / 2 &&
        Math.abs(point.y - keepout.center.y) < keepout.height / 2,
    ),
  )
  expect(hasWireInsideKeepout).toBe(true)

  const drcResult = evaluateRelaxedDrc({
    inputSrj: input,
    srjWithPointPairs: solver.srjWithPointPairs!,
    routedTraces,
    includeBoardClearance: true,
  })
  expect(drcResult.errors).toEqual([])
  expect(checkPcbCopperOverKeepout(drcResult.circuitJson)).toEqual([])

  const vias = drcResult.circuitJson.filter(
    (element): element is PcbVia => element.type === "pcb_via",
  )
  expect(vias.length).toBeGreaterThan(0)
  for (const via of vias) {
    const gapToKeepout =
      pointToBoxDistance(via, keepout) - via.outer_diameter / 2
    expect(gapToKeepout).toBeGreaterThan(0)
  }

  // Verify DRC catches a via if isViaKeepout was ignored during routing
  const inputWithoutViaKeepout: SimpleRouteJson = {
    ...structuredClone(input),
    obstacles: input.obstacles.filter((obstacle) => !obstacle.isViaKeepout),
  }
  const unconstrainedSolver =
    new AutoroutingPipelineSolver9_PreloadedTraceGraph(inputWithoutViaKeepout, {
      cacheProvider: null,
    })
  unconstrainedSolver.solve()
  const unconstrainedDrc = evaluateRelaxedDrc({
    inputSrj: input,
    srjWithPointPairs: unconstrainedSolver.srjWithPointPairs!,
    routedTraces: unconstrainedSolver.getOutputSimplifiedPcbTraces(),
    includeBoardClearance: true,
  })
  expect(
    unconstrainedDrc.errors.some(
      (error) => error.type === "pcb_placement_error",
    ),
  ).toBe(true)
})
