import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver } from "../../lib"
import type { SimpleRouteJson } from "../../lib/types"

test("reports an impossible uncoupled length alongside the returned copper", async () => {
  const input: SimpleRouteJson = await Bun.file(
    new URL(
      "../fixtures/core-differential-pair-pad-clearance.json",
      import.meta.url,
    ),
  ).json()
  input.differentialPairs![0]!.maxUncoupledLength = 0.001
  const solver = new AutoroutingPipelineSolver(input)
  solver.solve()
  const output = solver.getOutputSimpleRouteJson()
  expect(output.traces!.length).toBeGreaterThan(0)
  expect(output.postProcessingErrors).toContainEqual(
    expect.objectContaining({ reason: "no-valid-candidate" }),
  )
})
