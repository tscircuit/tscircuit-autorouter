import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import { hasOnlyUnchangedClearanceFindings } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/hasOnlyUnchangedClearanceFindings"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("an inherited edge finding on another trace does not veto a safe width change", () => {
  const input: SimpleRouteJson = {
    bounds: { minX: 0, minY: 0, maxX: 5, maxY: 5 },
    connections: [],
    obstacles: [],
    layerCount: 2,
    minTraceWidth: 0.1,
    minBoardEdgeClearance: 0.25,
  }
  const trace = (id: string, x: number, width: number): SimplifiedPcbTrace => ({
    type: "pcb_trace",
    pcb_trace_id: id,
    connection_name: id,
    route: [1, 2].map((y) => ({
      route_type: "wire",
      layer: "top",
      x,
      y,
      width,
    })),
  })
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: input,
    srjWithPointPairs: input,
    includeBoardClearance: true,
    includeBoardClearanceMeasurements: true,
    includeClearanceParticipants: true,
    drcOptions: { includeTraceContinuity: false },
  })
  const fixed = trace("fixed", 0.25, 0.1)
  const wide = trace("changed", 1, 0.4)
  const before = evaluate([fixed, trace("changed", 1, 0.2)])
  const canRefine = (candidate: SimplifiedPcbTrace) =>
    hasOnlyUnchangedClearanceFindings(before, evaluate([fixed, candidate]))

  expect(before.errors).toHaveLength(1)
  expect(evaluate([fixed, wide]).errors).toEqual(before.errors)
  expect(canRefine(wide)).toBe(true)
  expect(canRefine(trace("changed", 4.6, 0.4))).toBe(false)
  expect(canRefine(trace("changed", 0.46, 0.4))).toBe(false)
  expect(
    hasOnlyUnchangedClearanceFindings(
      before,
      evaluate([trace("fixed", 0.25, 0.2), wide]),
    ),
  ).toBe(false)
})
