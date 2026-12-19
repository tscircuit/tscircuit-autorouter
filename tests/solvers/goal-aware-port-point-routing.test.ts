import { expect, test } from "bun:test"
import { GoalAwarePortPointRoutingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/GoalAwarePortPointRoutingSolver"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import { createPreparedRoutingFixture } from "../fixtures/createPreparedRoutingFixture"

test("a costly terminal approach keeps the same paths with fewer forward expansions", (): void => {
  const { topology, problem, options } = createPreparedRoutingFixture()
  // Both routes in the first module must cross the last boundary. Each
  // occupies a different port, so the second search sees different costs.
  problem.portPenalty = new Float64Array(topology.portCount)
  for (const port of topology.regionIncidentPorts[2]!) {
    if (topology.incidentPortRegion[port]!.includes(1)) {
      problem.portPenalty[port] = 150
    }
  }

  const original = new PreparedPortPointRoutingSolver(
    topology,
    problem,
    options,
  )
  const solver = new GoalAwarePortPointRoutingSolver(topology, problem, options)
  original.solve()
  solver.solve()

  expect(original.solved).toBeTrue()
  expect(solver.solved).toBeTrue()
  expect(solver.state.regionSegments).toEqual(original.state.regionSegments)
  expect(solver.iterations).toBeLessThan(original.iterations)
})
