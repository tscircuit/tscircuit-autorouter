import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import type { SimpleRouteJson } from "lib/types"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import usbC555BoardSrj from "./assets/bug3130-usb-c-555-board.simple-route.json"

const countClearanceViolations = (
  solver: AutoroutingPipelineSolver9_PreloadedTraceGraph,
  traces: ReturnType<
    AutoroutingPipelineSolver9_PreloadedTraceGraph["getOutputSimplifiedPcbTraces"]
  >,
) => {
  const evaluator = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: solver.originalSrj,
    srjWithPointPairs: solver.srjWithPointPairs!,
    includeBoardClearance: true,
    drcOptions: {
      includeTraceContinuity: false,
      traceClearance:
        solver.originalSrj.minTraceToPadEdgeClearance ??
        solver.originalSrj.defaultObstacleMargin ??
        0.1,
      viaClearance:
        solver.originalSrj.minViaHoleEdgeToViaHoleEdgeClearance ?? 0.1,
      holeClearance: solver.originalSrj.minTraceToHoleEdgeClearance,
      viaToPadClearance: getViaToPadClearance(solver.originalSrj),
    },
  })
  return evaluator(traces).errors.length
}

test(
  "issue #3130: rejectClearanceViolatingRoutes drops violating traces and reports them with locations",
  () => {
    const srj = usbC555BoardSrj as unknown as SimpleRouteJson

    const defaultSolver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
      srj,
    )
    defaultSolver.solve()
    expect(defaultSolver.solved).toBe(true)
    expect(defaultSolver.getUnroutedConnections()).toEqual([])
    const defaultTraces = defaultSolver.getOutputSimplifiedPcbTraces()
    expect(
      countClearanceViolations(defaultSolver, defaultTraces),
    ).toBeGreaterThan(0)

    const strictSolver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
      srj,
      {
        rejectClearanceViolatingRoutes: true,
      },
    )
    strictSolver.solve()
    expect(strictSolver.solved).toBe(true)
    expect(strictSolver.failed).toBe(false)

    const unrouted = strictSolver.getUnroutedConnections()
    expect(unrouted.length).toBeGreaterThan(0)
    for (const report of unrouted) {
      expect(report.connectionName.length).toBeGreaterThan(0)
      expect(report.pcbTraceId.length).toBeGreaterThan(0)
      expect(report.reason.length).toBeGreaterThan(0)
      expect(report.locations.length).toBeGreaterThan(0)
      expect(report.violations.length).toBeGreaterThan(0)
      for (const loc of report.locations) {
        expect(Number.isFinite(loc.x)).toBe(true)
        expect(Number.isFinite(loc.y)).toBe(true)
      }
    }

    const strictTraces = strictSolver.getOutputSimplifiedPcbTraces()
    const strictTraceIds = new Set(
      strictTraces.map((trace) => trace.pcb_trace_id),
    )
    for (const report of unrouted) {
      expect(strictTraceIds.has(report.pcbTraceId)).toBe(false)
    }
    expect(strictTraces.length).toBe(defaultTraces.length - unrouted.length)
    expect(strictTraces.length).toBeGreaterThan(0)
    expect(countClearanceViolations(strictSolver, strictTraces)).toBe(0)

    const strictOutputSrj = strictSolver.getOutputSimpleRouteJson()
    expect(strictOutputSrj.traces).toHaveLength(strictTraces.length)
  },
  { timeout: 30_000 },
)

test("issue #3130: rejectClearanceViolatingRoutes keeps all routes when clearance is satisfied", () => {
  const cleanSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.15,
    minViaDiameter: 0.6,
    minTraceToPadEdgeClearance: 0.15,
    bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 },
    obstacles: [
      {
        type: "rect",
        layers: ["top"],
        center: { x: -5, y: 0 },
        width: 1,
        height: 1,
        connectedTo: ["conn_a", "pad_a1"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 5, y: 0 },
        width: 1,
        height: 1,
        connectedTo: ["conn_a", "pad_a2"],
      },
    ],
    connections: [
      {
        name: "conn_a",
        pointsToConnect: [
          { x: -5, y: 0, layer: "top", pointId: "pad_a1" },
          { x: 5, y: 0, layer: "top", pointId: "pad_a2" },
        ],
      },
    ],
  }

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(cleanSrj, {
    rejectClearanceViolatingRoutes: true,
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  expect(solver.getUnroutedConnections()).toEqual([])
  expect(solver.getOutputSimplifiedPcbTraces().length).toBeGreaterThan(0)
  expect(
    countClearanceViolations(solver, solver.getOutputSimplifiedPcbTraces()),
  ).toBe(0)
})
