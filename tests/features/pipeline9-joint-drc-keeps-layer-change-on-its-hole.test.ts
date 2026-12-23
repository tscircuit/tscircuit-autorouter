import { expect, test } from "bun:test"
import { Pipeline9JointDrcRepairSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9JointDrcRepairSolver"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("joint repair keeps a layer change inside the plated hole it uses", (): void => {
  const hole = { x: 0, y: 0, diameter: 0.35 }
  // Behind the hole, the route cuts through a pad of another net. Moving the
  // layer change aside clears that pad, but nothing is plated there.
  const route: HighDensityRoute = {
    connectionName: "signal",
    traceThickness: 0.1,
    viaDiameter: 0.35,
    vias: [],
    route: [
      { x: -2, y: 0, z: 0, pcb_port_id: "start" },
      { x: hole.x, y: hole.y, z: 0, toNextSegmentType: "through_obstacle" },
      { x: hole.x, y: hole.y, z: 1 },
      { x: 1, y: 0, z: 1 },
      { x: 2, y: 0, z: 1, pcb_port_id: "end" },
    ],
  }
  const fixedTrace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "fixed",
    connection_name: "other",
    isFixed: true,
    route: [
      { route_type: "wire", x: -2, y: 2.5, width: 0.1, layer: "top" },
      { route_type: "wire", x: 2, y: 2.5, width: 0.1, layer: "top" },
    ],
  }
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    minTraceToPadEdgeClearance: 0.1,
    minViaEdgeToPadEdgeClearance: 0.1,
    bounds: { minX: -3, maxX: 3, minY: -3, maxY: 3 },
    obstacles: [
      {
        type: "rect",
        shape: "circle",
        center: hole,
        width: hole.diameter,
        height: hole.diameter,
        layers: ["top", "bottom"],
        connectedTo: ["signal"],
      },
      {
        type: "rect",
        center: { x: 1, y: 0.12 },
        width: 0.6,
        height: 0.4,
        layers: ["bottom"],
        connectedTo: ["other"],
        circuitJsonMetadata: { pcb_smtpad_id: "other_pad" },
      },
    ],
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: -2, y: 0, layer: "top", pcb_port_id: "start" },
          { x: 2, y: 0, layer: "bottom", pcb_port_id: "end" },
        ],
      },
    ],
    traces: [fixedTrace],
  }
  const createSolver = (
    newHdRoutes: HighDensityRoute[],
  ): Pipeline9JointDrcRepairSolver =>
    new Pipeline9JointDrcRepairSolver({
      srj,
      srjWithPointPairs: srj,
      originalSrj: srj,
      newConnections: srj.connections,
      newHdRoutes,
      updatedPreloadedTraces: [fixedTrace],
      mutatedPreloadedTraceIds: new Set(),
      connMap: getConnectivityMapFromSimpleRouteJson(srj),
      obstacles: srj.obstacles,
      layerCount: 2,
      defaultViaDiameter: 0.35,
      defaultViaHoleDiameter: 0.15,
      effort: 1,
      colorMap: {},
    })
  const solver = createSolver([route])
  expect(solver.stats.initialJointDrcIssueCount).toBe(1)
  solver.solve()
  expect(solver.solved).toBeTrue()
  const repairedRoutes = solver.getOutput()
  expect(createSolver(repairedRoutes).stats.initialJointDrcIssueCount).toBe(0)

  const { route: points, vias } = repairedRoutes[0]!
  const layerChanges = points.filter(
    (point, index) => (points[index + 1]?.z ?? point.z) !== point.z,
  )
  expect(layerChanges.length).toBeGreaterThan(0)
  for (const { x, y } of layerChanges) {
    const isInHole = Math.hypot(x - hole.x, y - hole.y) <= hole.diameter / 2
    const isDrilled = vias.some((via) => via.x === x && via.y === y)
    expect(isInHole || isDrilled).toBeTrue()
  }
})
