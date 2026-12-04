import { expect, test } from "bun:test"
import { CapacityMeshEdgeSolver } from "lib/solvers/CapacityMeshSolver/CapacityMeshEdgeSolver"
import { CapacityMeshEdgeSolver2_NodeTreeOptimization } from "lib/solvers/CapacityMeshSolver/CapacityMeshEdgeSolver2_NodeTreeOptimization"
import { getTargetNodesWithRoutingAccess } from "lib/solvers/CapacityMeshSolver/getTargetNodesWithRoutingAccess"
import type { CapacityMeshNode } from "lib/types"

type ExitCase =
  | "owned"
  | "named-owner"
  | "foreign"
  | "corner"
  | "other-layer"
  | "unknown"

function createNodes(kind: ExitCase): CapacityMeshNode[] {
  const nodes: CapacityMeshNode[] = [
    {
      capacityMeshNodeId: "ground_terminal",
      center: { x: 0, y: 0 },
      width: 1,
      height: 1,
      layer: "z0",
      availableZ: [0],
      _containsObstacle: true,
      _containsTarget: true,
      _targetConnectionName: "ground_row_bond",
      _connectedTo: ["row_bond", "ground"],
    },
    {
      capacityMeshNodeId: "fixed_copper",
      center: { x: 1, y: 0 },
      width: 1,
      height: 1,
      layer: "z0",
      availableZ: [0],
      _containsObstacle: true,
      _containsTarget: true,
      _connectedTo: ["existing_ground_trace", "ground"],
    },
    {
      capacityMeshNodeId: "free_routing_region",
      center: { x: 2, y: 0 },
      width: 1,
      height: 1,
      layer: "z0",
      availableZ: [0],
    },
  ]
  if (kind === "named-owner")
    nodes[1]!._targetConnectionName = "another_ground_bond"
  if (kind === "foreign")
    nodes[1]!._connectedTo = ["existing_power_trace", "power"]
  if (kind === "corner") {
    nodes[1]!.center.y = 1
    nodes[2]!.center.y = 1
  }
  if (kind === "other-layer") {
    nodes[1]!.availableZ = [3]
    nodes[1]!.layer = "z3"
    nodes[2]!.availableZ = [3]
    nodes[2]!.layer = "z3"
  }
  if (kind === "unknown") nodes[1]!._connectedTo = undefined
  return nodes
}

test("a target can reach free space through adjacent fixed copper of the same owner", async (): Promise<void> => {
  for (const Solver of [
    CapacityMeshEdgeSolver,
    CapacityMeshEdgeSolver2_NodeTreeOptimization,
  ]) {
    for (const kind of [
      "owned",
      "named-owner",
      "foreign",
      "corner",
      "other-layer",
      "unknown",
    ] as const) {
      const nodes = createNodes(kind)
      const solver = new Solver(nodes)
      const shouldReachExit = kind === "owned" || kind === "named-owner"
      if (shouldReachExit) {
        solver.solve()
        expect(solver.solved).toBe(true)
        expect(solver.failed).toBe(false)
      } else {
        expect(() => solver.solve()).toThrow("no bordering routing edge")
      }
      const reachable = getTargetNodesWithRoutingAccess({
        nodes,
        edges: solver.edges,
      })
      expect(reachable.has("ground_terminal")).toBe(shouldReachExit)
    }
  }
  const solver = new CapacityMeshEdgeSolver2_NodeTreeOptimization(
    createNodes("owned"),
  )
  solver.solve()
  const graphics = solver.visualize()
  graphics.title =
    "Ground terminal exit through physically adjacent owned fixed copper"
  await expect(graphics).toMatchGraphicsSvg(import.meta.path)
})
