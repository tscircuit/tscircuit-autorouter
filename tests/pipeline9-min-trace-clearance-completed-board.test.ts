import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { fixedBranch } from "./fixtures/fixed-branch"
import { minimumWireGap } from "./fixtures/minimumWireGap"

test("a complete branch plan needs local repair only when a wire is too close", () => {
  for (const x of [3, 5.5]) {
    const srj = fixedBranch(0)
    srj.connections[0]!.minTraceClearance = 0.5
    const pointsToConnect = [0.8, 1.2].map((y, i) => ({
      x,
      y,
      layer: "top",
      pcb_port_id: `other${i}`,
    }))
    srj.connections.push({ name: "other", pointsToConnect })
    for (const { y } of pointsToConnect) {
      srj.obstacles.push({
        type: "rect",
        center: { x, y },
        width: 0.15,
        height: 0.15,
        layers: ["top"],
        connectedTo: ["other", "other0", "other1"],
      })
    }
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.error).toBeFalsy()
    expect(solver.preloadedTraceGraphSolver!.completedBoardPlan).toBeDefined()
    expect(solver.pipeline9JointDrcRepairSolver).toBeUndefined()
    expect(solver.exactRerouteSolver!.params.isEnabled).toBe(x === 5.5)
    const [branch, other] = solver.getOutputSimplifiedPcbTraces()
    expect(branch!.minTraceClearance).toBe(0.5)
    expect(minimumWireGap(branch!, other!)).toBeGreaterThanOrEqual(0.5 - 1e-6)
  }
})
