import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { fixedBranch } from "./fixtures/fixed-branch"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"

test("a complete branch plan needs local repair only when a pad is too close", () => {
  for (const x of [3, 5.55]) {
    const srj = fixedBranch(0)
    srj.connections[0]!.minTraceClearance = 0.5
    const pad = {
      type: "rect" as const,
      center: { x, y: 1 },
      width: 0.2,
      height: 0.2,
      layers: ["top"],
      connectedTo: ["other"],
      circuitJsonMetadata: { pcb_smtpad_id: "pad" },
    }
    srj.obstacles.push(pad)
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.error).toBeFalsy()
    expect(solver.preloadedTraceGraphSolver!.completedBoardPlan).toBeDefined()
    expect(solver.pipeline9JointDrcRepairSolver).toBeUndefined()
    expect(solver.exactRerouteSolver!.params.isEnabled).toBe(x === 5.55)
    const [branch] = solver.getOutputSimplifiedPcbTraces()
    expect(branch!.minTraceClearance).toBe(0.5)
    const wires = branch!.route.filter((p) => p.route_type === "wire")
    expect(wires.length).toBeGreaterThanOrEqual(2)
    for (let index = 1; index < wires.length; index++) {
      const start = wires[index - 1]!
      const end = wires[index]!
      const gap =
        getSegmentToObstacleDistance({ start, end, obstacle: pad }) -
        start.width / 2
      expect(gap).toBeGreaterThanOrEqual(0.5 - 1e-6)
    }
  }
})
