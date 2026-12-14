import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import { hasOnlyUnchangedClearanceFindings } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/hasOnlyUnchangedClearanceFindings"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("width refinement proves both traces of an inherited contact are unchanged", () => {
  const input: SimpleRouteJson = {
    bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 },
    connections: [],
    obstacles: [],
    layerCount: 2,
    minTraceWidth: 0.1,
  }
  const trace = (
    id: string,
    x: number,
    widths: number[],
  ): SimplifiedPcbTrace => ({
    type: "pcb_trace",
    pcb_trace_id: id,
    connection_name: id,
    route: widths.map((width, i) => ({
      route_type: "wire",
      layer: "top",
      x,
      y: i + 1,
      width,
    })),
  })
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: input,
    srjWithPointPairs: input,
    includeClearanceParticipants: true,
    drcOptions: { includeTraceContinuity: false },
  })
  const a = trace("a", 2, [0.1, 0.1, 0.1, 0.1, 0.1])
  const b = trace("b", 2.05, [0.1, 0.1, 0.1, 0.1, 0.1])
  const c = trace("c", 6, [0.1, 0.1, 0.1, 0.1, 0.1])
  const baseline = evaluate([a, b, c])
  expect(baseline.errors).toHaveLength(1)
  expect(baseline.errors[0]!.clearance_element_ids).toEqual(["a", "b"])
  expect(
    hasOnlyUnchangedClearanceFindings(
      baseline,
      evaluate([a, b, trace("c", 6, [0.2, 0.2, 0.2, 0.2, 0.2])]),
    ),
  ).toBe(true)

  // The checker reports the first overlapping segment of each pair. Widening
  // a later segment leaves the reported gap unchanged on the first segment.
  const alteredContact = evaluate([
    a,
    trace("b", 2.05, [0.1, 0.1, 0.1, 0.4, 0.4]),
    c,
  ])
  expect(alteredContact.errors).toEqual(baseline.errors)
  expect(hasOnlyUnchangedClearanceFindings(baseline, alteredContact)).toBe(
    false,
  )
})
