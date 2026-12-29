import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline4HighDensityRepairSolver } from "lib/solvers/HighDensityRepairSolver/Pipeline4HighDensityRepairSolver"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"

type ThroughViaRepairScenario = {
  nodeWithPortPoints: NodeWithPortPoints[]
  hdRoutes: HighDensityRoute[]
  obstacles: Obstacle[]
  connMap: ConnectivityMap
}

const createThroughViaRepairScenario = (): ThroughViaRepairScenario => {
  const nodeWithPortPoints: NodeWithPortPoints[] = [
    {
      capacityMeshNodeId: "node_0",
      center: { x: 0, y: 0 },
      width: 4,
      height: 4,
      availableZ: [0, 1, 2, 3],
      portPoints: [
        { x: -2, y: 0, z: 0, connectionName: "sig_a" },
        { x: 2, y: 0, z: 1, connectionName: "sig_a" },
      ],
    },
  ]

  const hdRoutes: HighDensityRoute[] = [
    {
      connectionName: "sig_a",
      rootConnectionName: "net_a",
      regionId: "node_0",
      traceThickness: 0.15,
      viaDiameter: 0.6,
      route: [
        { x: -2, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        { x: 2, y: 0, z: 1 },
      ],
      vias: [{ x: 0, y: 0 }],
    },
  ]

  const obstacles: Obstacle[] = [
    {
      type: "rect",
      center: { x: 0, y: 0 },
      width: 0.6,
      height: 0.6,
      layers: ["bottom"],
      connectedTo: ["foreign_pad"],
    },
  ]

  const connMap = new ConnectivityMap({
    net_a: ["sig_a"],
    net_b: ["foreign_pad"],
  })

  return { nodeWithPortPoints, hdRoutes, obstacles, connMap }
}

test("Pipeline4HighDensityRepairSolver enforces full-stack through-via span by default", (): void => {
  const solveWithViaOption = (
    allowBlindAndBuriedVias?: boolean,
  ): Pipeline4HighDensityRepairSolver => {
    const scenario = createThroughViaRepairScenario()
    const solver = new Pipeline4HighDensityRepairSolver({
      ...scenario,
      layerCount: 4,
      minClearance: 0.15,
      viaCopperClearance: 0.15,
      ...(allowBlindAndBuriedVias !== undefined
        ? { allowBlindAndBuriedVias }
        : {}),
    })
    solver.solve()
    expect(solver.failed).toBe(false)
    expect(solver.solved).toBe(true)
    return solver
  }

  const defaultSolver = solveWithViaOption(undefined)
  const explicitThroughSolver = solveWithViaOption(false)
  const blindOptInSolver = solveWithViaOption(true)

  const defaultViaSample =
    defaultSolver.sampleEntries[0]?.sample.nodeHdRoutes?.[0]?.vias?.[0]
  const explicitViaSample =
    explicitThroughSolver.sampleEntries[0]?.sample.nodeHdRoutes?.[0]?.vias?.[0]
  const blindViaSample =
    blindOptInSolver.sampleEntries[0]?.sample.nodeHdRoutes?.[0]?.vias?.[0]

  expect(defaultViaSample).toMatchObject({ minZ: 0, maxZ: 3 })
  expect(explicitViaSample).toMatchObject({ minZ: 0, maxZ: 3 })
  expect(blindViaSample?.minZ).toBeUndefined()
  expect(blindViaSample?.maxZ).toBeUndefined()

  expect(defaultSolver.getOutput()).toEqual(explicitThroughSolver.getOutput())

  const repairedVia = defaultSolver.getOutput()[0]!.vias[0]!
  expect(Math.hypot(repairedVia.x, repairedVia.y)).toBeGreaterThan(0.6)

  const blindVia = blindOptInSolver.getOutput()[0]!.vias[0]!
  expect(blindVia).toEqual({ x: 0, y: 0 })
})
