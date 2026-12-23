import { expect, test } from "bun:test"
import { HighDensityForceImproveSolver } from "high-density-repair01/lib/HighDensityForceImproveSolver"
import { Pipeline9HighDensityForceImproveSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensityForceImproveSolver"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"

const createSharedBgaViaScenario = (obstacles: Obstacle[]) => {
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "topology_merge_483",
    center: { x: 0.4, y: -3.6 },
    width: 0.44,
    height: 0.44,
    availableZ: [0, 1],
    portPoints: [
      {
        connectionName: "bga_net_mst0",
        rootConnectionName: "bga_net",
        x: 0.4,
        y: -3.38,
        z: 0,
      },
      {
        connectionName: "bga_net_mst0",
        rootConnectionName: "bga_net",
        x: 0.4,
        y: -3.82,
        z: 1,
      },
      {
        connectionName: "bga_net_mst2",
        rootConnectionName: "bga_net",
        x: 0.4,
        y: -3.38,
        z: 0,
      },
      {
        connectionName: "bga_net_mst2",
        rootConnectionName: "bga_net",
        x: 0.4,
        y: -3.82,
        z: 1,
      },
    ],
  }

  const makeBranch = (connectionName: string): HighDensityRoute => ({
    connectionName,
    rootConnectionName: "bga_net",
    regionId: "topology_merge_483",
    traceThickness: 0.15,
    viaDiameter: 0.3,
    route: [
      { x: 0.4, y: -3.38, z: 0 },
      { x: 0.418, y: -3.463, z: 0 },
      { x: 0.418, y: -3.582, z: 0 },
      { x: 0.418, y: -3.582, z: 1 },
      { x: 0.418, y: -3.701, z: 1 },
      { x: 0.4, y: -3.82, z: 1 },
    ],
    vias: [{ x: 0.418, y: -3.582 }],
  })

  const inputSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.15,
    minViaPadDiameter: 0.3,
    minViaEdgeToPadEdgeClearance: 0.1,
    bounds: { minX: -2, maxX: 3, minY: -6, maxY: 0 },
    obstacles,
    connections: [
      {
        name: "bga_net",
        pointsToConnect: [
          { x: 0.4, y: -3.38, layer: "top" },
          { x: 0.4, y: -3.82, layer: "bottom" },
        ],
      },
    ],
  }

  return {
    inputSrj,
    nodeWithPortPoints: [node],
    hdRoutes: [makeBranch("bga_net_mst0"), makeBranch("bga_net_mst2")],
    totalStepsPerNode: 20,
    preserveTopologyPortAnchors: true,
  }
}

test("Pipeline9HighDensityForceImproveSolver rejects splitting a shared BGA junction via into foreign BGA pad clearance", (): void => {
  const pad104: Obstacle = {
    type: "rect",
    layers: ["top"],
    center: { x: 0.0, y: -3.2 },
    width: 0.36,
    height: 0.36,
    connectedTo: ["pcb_smtpad_104", "foreign_net_104"],
  }
  const pad116: Obstacle = {
    type: "rect",
    layers: ["top"],
    center: { x: 0.8, y: -4.0 },
    width: 0.36,
    height: 0.36,
    connectedTo: ["pcb_smtpad_116", "foreign_net_116"],
  }
  const params = createSharedBgaViaScenario([pad104, pad116])

  const unguarded = new HighDensityForceImproveSolver(params)
  unguarded.solve()
  const splitVia116 = unguarded.getOutput()[1]!.vias[0]!
  const dx116 = Math.max(
    0,
    Math.abs(splitVia116.x - pad116.center.x) - pad116.width / 2,
  )
  const dy116 = Math.max(
    0,
    Math.abs(splitVia116.y - pad116.center.y) - pad116.height / 2,
  )
  expect(Math.hypot(dx116, dy116) - 0.15).toBeLessThan(0.1)

  const guarded = new Pipeline9HighDensityForceImproveSolver(params)
  guarded.solve()
  expect(guarded.solved).toBeTrue()
  expect(guarded.getOutput()[0]!.vias[0]).toEqual({ x: 0.418, y: -3.582 })
  expect(guarded.getOutput()[1]!.vias[0]).toEqual({ x: 0.418, y: -3.582 })

  // Same-net pads and copper pours do not block force improvement.
  const sameNetObstacles: Obstacle[] = [
    { ...pad104, connectedTo: ["bga_net"] },
    { ...pad116, connectedTo: ["bga_net"] },
  ]
  const guardedSameNet = new Pipeline9HighDensityForceImproveSolver(
    createSharedBgaViaScenario(sameNetObstacles),
  )
  guardedSameNet.solve()
  expect(guardedSameNet.getOutput()[1]!.vias[0]).toEqual(splitVia116)

  const pourObstacles: Obstacle[] = [
    { ...pad104, isCopperPour: true },
    { ...pad116, isCopperPour: true },
  ]
  const guardedPour = new Pipeline9HighDensityForceImproveSolver(
    createSharedBgaViaScenario(pourObstacles),
  )
  guardedPour.solve()
  expect(guardedPour.getOutput()[1]!.vias[0]).toEqual(splitVia116)

  // Boards without immutable copper respect minPadEdgeToPadEdgeClearance via
  // getViaToPadClearance while ignoring planning defaultObstacleMargin.
  const defaultMarginScenario = createSharedBgaViaScenario([pad104, pad116])
  delete defaultMarginScenario.inputSrj.minViaEdgeToPadEdgeClearance
  defaultMarginScenario.inputSrj.defaultObstacleMargin = 0.2
  const guardedDefaultMargin = new Pipeline9HighDensityForceImproveSolver(
    defaultMarginScenario,
  )
  guardedDefaultMargin.solve()
  expect(guardedDefaultMargin.getOutput()[0]!.vias[0]).toEqual({
    x: 0.418,
    y: -3.582,
  })
  expect(guardedDefaultMargin.getOutput()[1]!.vias[0]).toEqual({
    x: 0.418,
    y: -3.582,
  })

  const widerPad104: Obstacle = {
    ...pad104,
    center: { x: -0.04, y: -3.16 },
  }
  const widerPad116: Obstacle = {
    ...pad116,
    center: { x: 0.84, y: -4.04 },
  }
  const relaxedPadScenario = createSharedBgaViaScenario([
    widerPad104,
    widerPad116,
  ])
  delete relaxedPadScenario.inputSrj.minViaEdgeToPadEdgeClearance
  const guardedRelaxed = new Pipeline9HighDensityForceImproveSolver(
    relaxedPadScenario,
  )
  guardedRelaxed.solve()
  expect(guardedRelaxed.getOutput()[1]!.vias[0]).toEqual(splitVia116)

  const padRuleScenario = createSharedBgaViaScenario([widerPad104, widerPad116])
  delete padRuleScenario.inputSrj.minViaEdgeToPadEdgeClearance
  padRuleScenario.inputSrj.minPadEdgeToPadEdgeClearance = 0.15
  const guardedPadRule = new Pipeline9HighDensityForceImproveSolver(
    padRuleScenario,
  )
  guardedPadRule.solve()
  expect(guardedPadRule.getOutput()[0]!.vias[0]).toEqual({
    x: 0.418,
    y: -3.582,
  })
  expect(guardedPadRule.getOutput()[1]!.vias[0]).toEqual({
    x: 0.418,
    y: -3.582,
  })
})
