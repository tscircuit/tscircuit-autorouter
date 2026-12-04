import { expect, test } from "bun:test"
import { getSvgFromGraphicsObject, type Text } from "graphics-debug"
import { MultipleHighDensityRouteStitchSolver3 } from "lib/solvers/RouteStitchingSolver/MultipleHighDensityRouteStitchSolver3"

test("a valid terminal subset does not need to borrow another same-net branch", async (): Promise<void> => {
  const solver = new MultipleHighDensityRouteStitchSolver3({
    connections: [
      {
        name: "signal_mst0",
        __rootConnectionNames: ["signal"],
        pointsToConnect: [
          { x: -1.28, y: -0.165, layer: "bottom", pcb_port_id: "b" },
          { x: 0, y: 0, layer: "bottom", pcb_port_id: "a" },
        ],
      },
      {
        name: "signal_mst1",
        __rootConnectionNames: ["signal"],
        pointsToConnect: [
          { x: 0, y: 3, layer: "inner2", pcb_port_id: "c" },
          { x: 0, y: 0, layer: "bottom", pcb_port_id: "a" },
        ],
      },
    ],
    hdRoutes: [
      {
        connectionName: "signal_mst0",
        rootConnectionName: "signal",
        startPcbPortId: "a",
        traceThickness: 0.1,
        viaDiameter: 0.35,
        vias: [],
        route: [
          { x: 0, y: 0, z: 3 },
          { x: 1.08, y: 1.15, z: 3 },
        ],
      },
      {
        connectionName: "signal_mst0",
        rootConnectionName: "signal",
        startPcbPortId: "b",
        traceThickness: 0.1,
        viaDiameter: 0.35,
        vias: [],
        route: [
          { x: -1.28, y: -0.165, z: 3 },
          { x: -0.705, y: 0.31, z: 3 },
        ],
      },
      {
        connectionName: "signal_mst0",
        rootConnectionName: "signal",
        traceThickness: 0.1,
        viaDiameter: 0.35,
        vias: [{ x: -0.705, y: 2.379 }],
        route: [
          { x: -0.705, y: 0.31, z: 3 },
          { x: -0.705, y: 2.379, z: 3 },
          { x: -0.705, y: 2.379, z: 2 },
          { x: 1.08, y: 2.146, z: 2 },
        ],
      },
      {
        connectionName: "signal_mst1",
        rootConnectionName: "signal",
        startPcbPortId: "c",
        endPcbPortId: "a",
        traceThickness: 0.1,
        viaDiameter: 0.35,
        vias: [{ x: -2, y: 3 }],
        route: [
          { x: 0, y: 3, z: 2 },
          { x: -2, y: 3, z: 2 },
          { x: -2, y: 3, z: 3 },
          { x: -2, y: -1, z: 3 },
          { x: 0, y: 0, z: 3 },
        ],
      },
    ],
    layerCount: 4,
    preserveTerminalPcbPortIds: true,
    preferSameLayerTerminalEndpoints: true,
    minClearance: 0.1,
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  const branch = solver.mergedHdRoutes.filter(
    (route) => route.connectionName === "signal_mst0",
  )
  expect(branch).toHaveLength(1)
  expect(new Set([branch[0]!.startPcbPortId, branch[0]!.endPcbPortId])).toEqual(
    new Set(["a", "b"]),
  )
  expect(branch[0]!.vias).toHaveLength(0)
  const graphics = solver.visualize()
  graphics.texts = solver.mergedHdRoutes.map(
    (route, index): Text => ({
      text: `${route.connectionName}: ${route.startPcbPortId} → ${route.endPcbPortId}`,
      x: -2,
      y: -1.5 - index * 0.3,
      fontSize: 0.15,
      color: "#334155",
    }),
  )
  await expect(
    getSvgFromGraphicsObject(graphics, { backgroundColor: "white" }),
  ).toMatchSvgSnapshot(import.meta.path)
})
