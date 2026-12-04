import { expect, test } from "bun:test"
import { MultipleHighDensityRouteStitchSolver3 } from "lib/solvers/RouteStitchingSolver/MultipleHighDensityRouteStitchSolver3"

test("drops a disconnected island after routing both PCB terminals", (): void => {
  const solver = new MultipleHighDensityRouteStitchSolver3({
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "pcb_port_start" },
          { x: 10, y: 0, layer: "top", pcb_port_id: "pcb_port_end" },
        ],
      },
    ],
    hdRoutes: [
      {
        connectionName: "signal",
        startPcbPortId: "pcb_port_start",
        endPcbPortId: "pcb_port_end",
        traceThickness: 0.15,
        viaDiameter: 0.6,
        route: [
          { x: 0, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "signal",
        traceThickness: 0.15,
        viaDiameter: 0.6,
        route: [
          { x: 5, y: 1, z: 0 },
          { x: 5, y: 1, z: 1 },
        ],
        vias: [{ x: 5, y: 1 }],
      },
    ],
    layerCount: 2,
    preserveTerminalPcbPortIds: true,
  })

  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.mergedHdRoutes).toHaveLength(1)
  expect(solver.mergedHdRoutes[0]?.startPcbPortId).toBe("pcb_port_start")
  expect(solver.mergedHdRoutes[0]?.endPcbPortId).toBe("pcb_port_end")
})

test("drops a disconnected island when one connection terminal is a breakout point without pcb_port_id", (): void => {
  const solver = new MultipleHighDensityRouteStitchSolver3({
    connections: [
      {
        name: "breakout_signal",
        pointsToConnect: [
          {
            pointId: "pcb_breakout_point_0",
            x: 10.2,
            y: 26.8,
            layer: "inner2",
          },
          {
            pointId: "pcb_port_end",
            pcb_port_id: "pcb_port_end",
            x: 7.25,
            y: 31.25,
            layer: "top",
          },
        ],
      },
    ],
    hdRoutes: [
      {
        connectionName: "breakout_signal",
        endPcbPortId: "pcb_port_end",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 10.2, y: 26.8, z: 2 },
          { x: 8.5, y: 29.0, z: 2 },
          { x: 8.5, y: 29.0, z: 0 },
          { x: 7.25, y: 31.25, z: 0 },
        ],
        vias: [{ x: 8.5, y: 29.0 }],
      },
      {
        connectionName: "breakout_signal",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 25, y: 25, z: 0 },
          { x: 25, y: 26, z: 0 },
        ],
        vias: [],
      },
    ],
    layerCount: 4,
    preserveTerminalPcbPortIds: true,
  })

  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.mergedHdRoutes).toHaveLength(1)
  const merged = solver.mergedHdRoutes[0]!
  expect(merged.startPcbPortId ?? merged.endPcbPortId).toBe("pcb_port_end")
  expect([merged.route[0], merged.route.at(-1)]).toContainEqual({
    x: 10.2,
    y: 26.8,
    z: 2,
  })
})
