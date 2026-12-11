import { expect, test } from "bun:test"
import { LengthMatchingPostProcessingSolver } from "lib/solvers/length-matching-post-processing-solver"

test("LengthMatchingPostProcessingSolver skips an unsatisfiable congested bus without polluting sibling members while still matching independent buses", (): void => {
  const solver = new LengthMatchingPostProcessingSolver({
    bounds: { minX: 0, maxX: 20, minY: 0, maxY: 16 },
    layerCount: 2,
    obstacleMargin: 0.15,
    differentialPairs: [],
    obstacles: [
      // Tightly flanks blocked_shortest so no meander tooth can fit beside it.
      {
        obstacleId: "wall_above",
        type: "rect",
        layers: ["top"],
        center: { x: 10, y: 2.35 },
        width: 18,
        height: 0.2,
        connectedTo: ["other_net_a"],
      },
      {
        obstacleId: "wall_below",
        type: "rect",
        layers: ["top"],
        center: { x: 10, y: 1.65 },
        width: 18,
        height: 0.2,
        connectedTo: ["other_net_b"],
      },
    ],
    connections: [
      {
        name: "blocked_ref",
        pointsToConnect: [
          { x: 1, y: 10, layer: "top" },
          { x: 19, y: 10, layer: "top" },
        ],
      },
      {
        name: "blocked_mid",
        pointsToConnect: [
          { x: 1, y: 6, layer: "top" },
          { x: 15, y: 6, layer: "top" },
        ],
      },
      {
        name: "blocked_shortest",
        pointsToConnect: [
          { x: 1, y: 2, layer: "top" },
          { x: 9, y: 2, layer: "top" },
        ],
      },
      {
        name: "ok_ref",
        pointsToConnect: [
          { x: 1, y: 15, layer: "top" },
          { x: 19, y: 15, layer: "top" },
        ],
      },
      {
        name: "ok_tunable",
        pointsToConnect: [
          { x: 1, y: 13, layer: "top" },
          { x: 15, y: 13, layer: "top" },
        ],
      },
    ],
    buses: [
      {
        busId: "BLOCKED_BUS",
        maxLengthSkew: 0.25,
        // Declared with blocked_mid before blocked_shortest to verify
        // shortest-member-first checks fail fast without meandering blocked_mid.
        connectionNames: ["blocked_ref", "blocked_mid", "blocked_shortest"],
      },
      {
        busId: "OK_BUS",
        maxLengthSkew: 0.25,
        connectionNames: ["ok_ref", "ok_tunable"],
      },
    ],
    hdRoutes: [
      {
        connectionName: "blocked_ref",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 10, z: 0 },
          { x: 19, y: 10, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "blocked_mid",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 6, z: 0 },
          { x: 15, y: 6, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "blocked_shortest",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 2, z: 0 },
          { x: 9, y: 2, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "ok_ref",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 15, z: 0 },
          { x: 19, y: 15, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: "ok_tunable",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 13, z: 0 },
          { x: 15, y: 13, z: 0 },
        ],
        vias: [],
      },
    ],
  })

  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)
  expect(solver.stats.skippedLengthMatchingBatchCount).toBe(1)

  const outputRoutes = solver.getOutput().hdRoutes
  const getLength = (name: string): number => {
    const route = outputRoutes.find((r) => r.connectionName === name)!
    return route.route
      .slice(1)
      .reduce(
        (sum, p, i) =>
          sum + Math.hypot(p.x - route.route[i]!.x, p.y - route.route[i]!.y),
        0,
      )
  }

  // BLOCKED_BUS fails fast on blocked_shortest and leaves blocked_mid untouched.
  expect(getLength("blocked_mid")).toBeCloseTo(14, 6)
  expect(getLength("blocked_shortest")).toBeCloseTo(8, 6)

  // Independent OK_BUS still gets length-matched within tolerance.
  expect(
    Math.abs(getLength("ok_ref") - getLength("ok_tunable")),
  ).toBeLessThanOrEqual(0.25)
})
