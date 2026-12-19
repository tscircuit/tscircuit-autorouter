import { expect, test } from "bun:test"
import { getPipeline9ClearanceViolations } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getPipeline9ClearanceViolations"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import {
  issue3130Input,
  issue3130Traces,
} from "./fixtures/issue3130-via-pad-clearance"

test("Pipeline9 reports new via-to-pad failures without blaming supplied copper", (): void => {
  const input = structuredClone(issue3130Input)
  const [first, second] = structuredClone(issue3130Traces)
  const reference = evaluateRelaxedDrc({
    inputSrj: input,
    srjWithPointPairs: input,
    routedTraces: [first, second],
    drcOptions: { includeTraceContinuity: false },
  })

  expect(reference.errorsWithCenters).toHaveLength(2)

  const both = getPipeline9ClearanceViolations(input, input, [first, second])

  expect(both.map((error) => error.connectionNames)).toEqual([
    [first.connection_name],
    [second.connection_name],
  ])
  expect(both.map((error) => error.center)).toEqual(
    reference.errorsWithCenters.map((error) => error.center),
  )

  const withPreload = { ...input, traces: [first] }

  expect(
    getPipeline9ClearanceViolations(withPreload, withPreload, [second]),
  ).toEqual([both[1]])
})
