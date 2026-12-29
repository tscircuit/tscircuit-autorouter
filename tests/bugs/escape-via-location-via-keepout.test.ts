import { expect, test } from "bun:test"
import { pointToBoxDistance } from "@tscircuit/math-utils"
import { EscapeViaLocationSolver } from "lib/solvers/EscapeViaLocationSolver/EscapeViaLocationSolver"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import { addApproximatingRectsToSrj } from "lib/utils/addApproximatingRectsToSrj"

test("EscapeViaLocationSolver and addApproximatingRectsToSrj preserve isViaKeepout semantics", (): void => {
  const padObstacle: Obstacle = {
    obstacleId: "pad_0",
    type: "rect",
    layers: ["top"],
    center: { x: 0, y: 0 },
    width: 1,
    height: 1,
    connectedTo: ["net_gnd", "port_0"],
  }
  const colocatedKeepout: Obstacle = {
    obstacleId: "keepout_right",
    type: "rect",
    layers: ["top", "bottom"],
    center: { x: 1.5, y: 0 },
    width: 2,
    height: 4,
    connectedTo: [],
    isViaKeepout: true,
  }
  const copperPour: Obstacle = {
    obstacleId: "pour_bottom_gnd",
    type: "rect",
    layers: ["bottom"],
    center: { x: 0, y: 0 },
    width: 16,
    height: 16,
    connectedTo: ["net_gnd"],
    isCopperPour: true,
  }

  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.25,
    minViaDiameter: 0.8,
    bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10 },
    obstacles: [
      padObstacle,
      { ...colocatedKeepout, center: { x: 0, y: 0 }, width: 1, height: 1 },
      colocatedKeepout,
      copperPour,
    ],
    connections: [
      {
        name: "net_gnd",
        pointsToConnect: [
          {
            x: 0,
            y: 0,
            layer: "top",
            pointId: "port_0",
            pcb_port_id: "port_0",
          },
          {
            x: 6,
            y: 0,
            layer: "bottom",
            pointId: "port_1",
            pcb_port_id: "port_1",
          },
        ],
      },
    ],
  }

  const preprocessed = addApproximatingRectsToSrj(srj)
  expect(
    preprocessed.obstacles.filter(
      (obstacle) =>
        obstacle.center.x === 0 &&
        obstacle.center.y === 0 &&
        obstacle.width === 1 &&
        obstacle.height === 1,
    ).length,
  ).toBeGreaterThanOrEqual(2)

  const solver = new EscapeViaLocationSolver({
    ...srj,
    obstacles: [padObstacle, colocatedKeepout, copperPour],
  })
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.createdEscapeVias).toHaveLength(1)
  const escapeVia = solver.createdEscapeVias[0]!
  const gapToKeepout =
    pointToBoxDistance(escapeVia, colocatedKeepout) - solver.viaRadius
  expect(gapToKeepout).toBeGreaterThan(0)
})
