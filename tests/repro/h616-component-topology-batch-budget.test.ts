import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import {
  ComponentTopologyBatchSolver,
  type ComponentTopologyBatchSolverParams,
} from "lib/solvers/TopologyPlanningSolver/topologyPlanningShared"

test("component topology batch lets all four H616 component solvers finish within their own budgets", () => {
  const input = JSON.parse(
    gunzipSync(
      new Uint8Array(
        readFileSync(
          new URL(
            "../fixtures/assets/h616-wide-component-topology-batch.json.gz",
            import.meta.url,
          ),
        ),
      ),
    ).toString(),
  ) as ComponentTopologyBatchSolverParams
  const originalInput = JSON.stringify(input)
  const solver = new ComponentTopologyBatchSolver(input)

  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)
  expect(solver.iterations).toBeGreaterThan(100_000)
  expect(solver.getOutput().componentMeshNodes).toHaveLength(4)
  expect(
    solver.getOutput().componentMeshNodes.every((nodes) => nodes.length > 0),
  ).toBe(true)
  expect(JSON.stringify(input)).toBe(originalInput)
})
