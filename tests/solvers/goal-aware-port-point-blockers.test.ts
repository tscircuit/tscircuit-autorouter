import { expect, test } from "bun:test"
import { GoalAwarePortPointRoutingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/GoalAwarePortPointRoutingSolver"
import { createPreparedRoutingFixture } from "../fixtures/createPreparedRoutingFixture"

test("an isolated destination reroutes the movable blocker while respecting reserved ports", (): void => {
  const { topology, problem, options } = createPreparedRoutingFixture()
  const [shared, ...reserved] = topology.regionIncidentPorts[2]!.filter(
    (port) => topology.incidentPortRegion[port]!.includes(1),
  )
  // The first net prefers the shared crossing. The second net needs it
  // because all other ways into its last region belong to the first net.
  problem.portReservationNetId = new Int32Array(topology.portCount).fill(-1)
  problem.portPenalty = new Float64Array(topology.portCount)
  for (const port of reserved) {
    problem.portReservationNetId[port] = problem.routeNet[0]!
    problem.portPenalty[port] = 2
  }
  const solver = new GoalAwarePortPointRoutingSolver(topology, problem, options)
  solver.solve()

  expect(solver.solved).toBeTrue()
  expect(solver.getSelectiveReripStats()).toMatchObject({
    selectiveRipCount: 1,
    globalReripCount: 0,
    lastFailedRouteId: 1,
    lastRippedRouteIds: [0],
  })
  const goalSegments = solver.state.regionSegments[2]!
  expect(goalSegments).toContainEqual([1, shared, problem.routeEndPort[1]])
  const firstRoute = goalSegments.find(([id]) => id === 0)!
  expect(reserved).toContain(firstRoute[1])
  expect(firstRoute[2]).toBe(problem.routeEndPort[0]!)
})
