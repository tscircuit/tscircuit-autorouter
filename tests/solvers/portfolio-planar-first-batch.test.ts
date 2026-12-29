import { expect, test } from "bun:test"
import { PortfolioSingleIntraNodeSolver } from "lib/solvers/HyperHighDensitySolver/PortfolioSingleIntraNodeSolver"
import type { NodeWithPortPoints } from "lib/types/high-density-types"

test("planar first batch matches the full portfolio, including a rejected winner", (): void => {
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "planar",
    center: { x: 0, y: 0 },
    width: 4,
    height: 4,
    availableZ: [0, 1],
    portPoints: [
      { x: -2, y: 1, z: 0, connectionName: "a" },
      { x: 2, y: 1, z: 0, connectionName: "a" },
      { x: -2, y: -1, z: 0, connectionName: "b" },
      { x: 2, y: -1, z: 0, connectionName: "b" },
    ],
  }
  for (const count of [2, 4]) {
    for (const rejectFirst of [false, true]) {
      const create = (): PortfolioSingleIntraNodeSolver => {
        let calls = 0
        return new PortfolioSingleIntraNodeSolver({
          nodeWithPortPoints: {
            ...node,
            portPoints: node.portPoints.slice(0, count),
          },
          cacheProvider: null,
          priorityDagSearch: true,
          captureSearchDebug: false,
          enableNegotiatedSearch: true,
          solutionValidator: () => !rejectFirst || calls++ > 0,
        })
      }
      const eager = create()
      eager.initializeSolvers()
      eager.solve()
      const deferred = create()
      deferred.solve()
      expect(deferred.solved).toBe(true)
      expect(deferred.iterations).toBe(eager.iterations)
      expect(deferred.solvedRoutes).toEqual(eager.solvedRoutes)
      expect(deferred.stats.candidateRejections).toBe(
        eager.stats.candidateRejections,
      )
      expect(deferred.supervisedSolvers!.length).toBe(
        rejectFirst ? eager.supervisedSolvers!.length : 1,
      )
    }
  }
})
