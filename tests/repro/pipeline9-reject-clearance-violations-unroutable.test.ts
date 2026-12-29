import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("issue 3130: Pipeline9 rejects clearance-violating routes with connection and location when rejectClearanceViolations is enabled", (): void => {
  const srj: SimpleRouteJson = {
    layerCount: 1,
    minTraceWidth: 0.2,
    minViaDiameter: 0.6,
    minTraceToPadEdgeClearance: 0.35,
    bounds: { minX: -5, maxX: 5, minY: -4, maxY: 4 },
    obstacles: [
      {
        type: "rect",
        layers: ["top"],
        center: { x: -3.5, y: 1.5 },
        width: 0.6,
        height: 0.6,
        connectedTo: ["conn_A", "port_A1"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 3.5, y: 1.5 },
        width: 0.6,
        height: 0.6,
        connectedTo: ["conn_A", "port_A2"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 0, y: 2.9 },
        width: 1.0,
        height: 2.2,
        connectedTo: ["net_wall_top"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 0, y: 0.1 },
        width: 1.0,
        height: 2.2,
        connectedTo: ["net_wall_mid"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 0, y: -1.1 },
        width: 10.0,
        height: 0.4,
        connectedTo: ["net_divider"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: -3.5, y: -2.5 },
        width: 0.6,
        height: 0.6,
        connectedTo: ["conn_B", "port_B1"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 3.5, y: -2.5 },
        width: 0.6,
        height: 0.6,
        connectedTo: ["conn_B", "port_B2"],
      },
    ],
    connections: [
      {
        name: "conn_A",
        pointsToConnect: [
          { x: -3.5, y: 1.5, layer: "top", pcb_port_id: "port_A1" },
          { x: 3.5, y: 1.5, layer: "top", pcb_port_id: "port_A2" },
        ],
      },
      {
        name: "conn_B",
        pointsToConnect: [
          { x: -3.5, y: -2.5, layer: "top", pcb_port_id: "port_B1" },
          { x: 3.5, y: -2.5, layer: "top", pcb_port_id: "port_B2" },
        ],
      },
    ],
  }

  // Exercise the same narrow gap in both legacy modes. A clean board alone
  // would also pass if clearance rejection were enabled unconditionally.
  for (const options of [{}, { rejectClearanceViolations: false }]) {
    const permissiveSolver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
      structuredClone(srj),
      options,
    )
    permissiveSolver.solve()
    expect(permissiveSolver.solved).toBe(true)
    expect(permissiveSolver.failed).toBe(false)
    expect(permissiveSolver.unroutedConnectionNames).toEqual([])
    expect(permissiveSolver.clearanceViolations).toEqual([])
    const traces = permissiveSolver.getOutputSimplifiedPcbTraces()
    const names = traces.map((trace): string => trace.connection_name)
    expect(names.sort()).toEqual(["conn_A", "conn_B"])
  }

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
    rejectClearanceViolations: true,
  })
  solver.solve()

  expect(solver.failed).toBe(true)
  expect(solver.solved).toBe(false)
  expect(solver.unroutedConnectionNames).toEqual(["conn_A"])
  expect(solver.clearanceViolations.length).toBeGreaterThan(0)
  for (const violation of solver.clearanceViolations) {
    expect(violation.connectionName).toBe("conn_A")
    expect(violation.location).toBeDefined()
    expect(Number.isFinite(violation.location!.x)).toBe(true)
    expect(Number.isFinite(violation.location!.y)).toBe(true)
    expect(violation.actualClearance).toBeLessThan(0.35)
    expect(violation.minimumClearance).toBe(0.35)
  }
  expect(solver.error).toContain("conn_A")
  expect(() => solver.getOutputSimplifiedPcbTraces()).toThrow()

  const compliantTraces = solver.getClearanceCompliantTraces()
  expect(compliantTraces.map((trace) => trace.connection_name)).toEqual([
    "conn_B",
  ])
})
