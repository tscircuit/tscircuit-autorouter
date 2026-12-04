import { expect, test } from "bun:test"
import { getSvgFromGraphicsObject, type Text } from "graphics-debug"
import { MultipleHighDensityRouteStitchSolver3 } from "lib/solvers/RouteStitchingSolver/MultipleHighDensityRouteStitchSolver3"

test("same-net branches can borrow the path through a shared internal via", async (): Promise<void> => {
  const solver = new MultipleHighDensityRouteStitchSolver3({
    connections: [
      {
        name: "signal_mst0",
        __rootConnectionNames: ["signal"],
        pointsToConnect: [
          { x: -1, y: 0, layer: "bottom", pcb_port_id: "a" },
          { x: 1, y: 0, layer: "bottom", pcb_port_id: "b" },
        ],
      },
      {
        name: "signal_mst1",
        __rootConnectionNames: ["signal"],
        pointsToConnect: [
          { x: 0, y: 3, layer: "inner2", pcb_port_id: "c" },
          { x: -1, y: 0, layer: "bottom", pcb_port_id: "a" },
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
          { x: -1, y: 0, z: 3 },
          { x: 3, y: 1, z: 3 },
        ],
      },
      {
        connectionName: "signal_mst0",
        rootConnectionName: "signal",
        endPcbPortId: "b",
        traceThickness: 0.1,
        viaDiameter: 0.35,
        vias: [{ x: 0, y: 1 }],
        route: [
          { x: 3, y: 2, z: 2 },
          { x: 0, y: 1, z: 2 },
          { x: 0, y: 1, z: 3 },
          { x: 1, y: 0, z: 3 },
        ],
      },
      {
        connectionName: "signal_mst1",
        rootConnectionName: "signal",
        startPcbPortId: "c",
        endPcbPortId: "a",
        traceThickness: 0.1,
        viaDiameter: 0.35,
        vias: [{ x: 0, y: 1 }],
        route: [
          { x: 0, y: 3, z: 2 },
          { x: 0, y: 1, z: 2 },
          { x: 0, y: 1, z: 3 },
          { x: -1, y: 0, z: 3 },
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
  expect(branch[0]!.route.some((point) => point.x === 3)).toBe(false)
  const graphics = solver.visualize()
  graphics.texts = solver.mergedHdRoutes.map(
    (route, index): Text => ({
      text: `${route.connectionName}: ${route.startPcbPortId} → ${route.endPcbPortId}`,
      x: -1,
      y: -0.6 - index * 0.3,
      fontSize: 0.15,
      color: "#334155",
    }),
  )
  await expect(
    getSvgFromGraphicsObject(graphics, { backgroundColor: "white" }),
  ).toMatchSvgSnapshot(import.meta.path)
})
