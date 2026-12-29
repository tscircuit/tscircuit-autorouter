import { expect, test } from "bun:test"
import { evaluatePipeline9FinalClearance } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/evaluatePipeline9FinalClearance"
import {
  issue3130Input,
  issue3130Traces,
} from "../fixtures/issue3130-via-pad-clearance"

test("issue 3130: evaluatePipeline9FinalClearance reports both via-to-pad violations with connection names and locations", (): void => {
  const input = structuredClone(issue3130Input)
  const traces = structuredClone(issue3130Traces)

  const result = evaluatePipeline9FinalClearance({
    originalSrj: input,
    srjWithPointPairs: input,
    routedTraces: traces,
  })

  expect(result.unroutedConnectionNames).toEqual(
    input.connections.map((connection) => connection.name).sort(),
  )
  expect(result.violations).toHaveLength(2)
  expect(result.compliantTraces).toEqual([])
  for (const violation of result.violations) {
    expect(violation.location).toBeDefined()
    expect(violation.actualClearance).toBeLessThan(0.2)
    expect(violation.minimumClearance).toBe(0.2)
  }
  expect(result.errorMessage).toContain("Clearance violations prevent routing")
  for (const connectionName of result.unroutedConnectionNames) {
    expect(result.errorMessage).toContain(connectionName)
  }
})
