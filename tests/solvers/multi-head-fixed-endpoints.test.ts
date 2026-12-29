import { expect, test } from "bun:test"
import { MultiHeadPolyLineIntraNodeSolver3 } from "lib/solvers/HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/MultiHeadPolyLineIntraNodeSolver3_ViaPossibilitiesSolverIntegration"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"

test("fixed endpoints must preclude both ordinary and final acceptance", (): void => {
  for (const [layer, gap, shared, impossible] of [
    [0, 0.1, false, true],
    [0, 0.001, false, false],
    [1, 0.1, false, false],
    [0, 0.1, true, false],
  ] as const) {
    const solver = new MultiHeadPolyLineIntraNodeSolver3({
      nodeWithPortPoints: {
        capacityMeshNodeId: "close-terminals",
        width: 4,
        height: 4,
        center: { x: 0, y: 0 },
        availableZ: [0, 1],
        portPoints: [
          { x: -2, y: 0, z: 0, connectionName: "a" },
          { x: 2, y: 0, z: 0, connectionName: "a" },
          { x: -2, y: 0.2, z: layer, connectionName: "b" },
          { x: 2, y: 1, z: layer, connectionName: "b" },
        ],
      },
      connMap: new ConnectivityMap(shared ? { net: ["a", "b"] } : {}),
      hyperParameters: { MINIMUM_FINAL_ACCEPTANCE_GAP: gap },
    })
    solver.step()
    expect(solver.candidates.length).toBeGreaterThan(0)
    expect(solver.failed).toBe(impossible)
    if (impossible) expect(solver.error).toContain("Fixed endpoints")
  }
})
