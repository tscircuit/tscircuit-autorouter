import { expect, test } from "bun:test"
import { HighDensityForceImproveSolver } from "high-density-repair01/lib/HighDensityForceImproveSolver"
import { Pipeline9HighDensityForceImproveSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensityForceImproveSolver"
import { createForceImproveViaPadValidator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createForceImproveViaPadValidator"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { createPipeline9TestRuntime } from "../fixtures/createPipeline9TestRuntime"

type Point2D = {
  x: number
  y: number
}

const PAD_116_CENTER = { x: 0.8, y: -4 }
const PAD_SIZE = 0.36
const VIA_DIAMETER = 0.3

const getPadCopperGap = (via: { x: number; y: number }): number => {
  const halfSize = PAD_SIZE / 2
  const dx = Math.max(
    PAD_116_CENTER.x - halfSize - via.x,
    0,
    via.x - (PAD_116_CENTER.x + halfSize),
  )
  const dy = Math.max(
    PAD_116_CENTER.y - halfSize - via.y,
    0,
    via.y - (PAD_116_CENTER.y + halfSize),
  )
  return Math.hypot(dx, dy) - VIA_DIAMETER / 2
}

const createBgaNodeRoutes = (): {
  node: NodeWithPortPoints
  routes: HighDensityRoute[]
} => {
  const viaX = 0.4178378378378378
  const viaY = -3.5821621621621618
  const branchNames = [
    "bga_conn_013__passive_conn_031__passive_conn_033_mst0",
    "bga_conn_013__passive_conn_031__passive_conn_033_mst2",
  ]
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "topology_merge_483",
    center: { x: 0.4, y: -3.6 },
    width: 0.44,
    height: 0.44,
    availableZ: [0, 1],
    portPoints: branchNames.flatMap((connectionName) => [
      {
        x: 0.4,
        y: -3.38,
        z: 0,
        connectionName,
        rootConnectionName: "bga_conn_013",
      },
      {
        x: 0.4,
        y: -3.82,
        z: 1,
        connectionName,
        rootConnectionName: "bga_conn_013",
      },
    ]),
  }
  const routes: HighDensityRoute[] = branchNames.map((connectionName) => ({
    connectionName,
    rootConnectionName: "bga_conn_013",
    regionId: node.capacityMeshNodeId,
    traceThickness: 0.1,
    viaDiameter: VIA_DIAMETER,
    route: [
      { x: 0.4, y: -3.38, z: 0 },
      { x: viaX, y: -3.463243243243243, z: 0 },
      { x: viaX, y: viaY, z: 0 },
      { x: viaX, y: viaY, z: 1 },
      { x: viaX, y: -3.7010810810810812, z: 1 },
      { x: 0.4, y: -3.82, z: 1 },
    ],
    vias: [{ x: viaX, y: viaY }],
  }))
  return { node, routes }
}

const createSrjWithObstacles = (obstacles: Obstacle[]): SimpleRouteJson => ({
  layerCount: 2,
  minTraceWidth: 0.15,
  minViaDiameter: VIA_DIAMETER,
  bounds: { minX: -2, maxX: 8, minY: -6, maxY: 2 },
  connections: [
    {
      name: "bga_conn_013",
      rootConnectionName: "bga_conn_013",
      pointsToConnect: [
        { x: 0, y: -2.4, layer: "top", pcb_port_id: "pcb_port_93" },
        { x: 7.13, y: 0.7, layer: "top", pcb_port_id: "pcb_port_133" },
      ],
    },
  ],
  obstacles,
})

const createForeignPadObstacle = (): Obstacle => ({
  type: "rect",
  layers: ["top"],
  center: PAD_116_CENTER,
  width: PAD_SIZE,
  height: PAD_SIZE,
  connectedTo: ["pcb_smtpad_116", "connectivity_net499", "pcb_port_116"],
  circuitJsonMetadata: {
    pcb_smtpad_id: "pcb_smtpad_116",
    pcb_port_id: "pcb_port_116",
  },
})

test("force improvement rejects foreign BGA pad encroachments while allowing same-net pads", async (): Promise<void> => {
  const { node, routes } = createBgaNodeRoutes()
  const baseParams = {
    nodeWithPortPoints: [node],
    hdRoutes: routes,
    totalStepsPerNode: 20,
    nodeAssignmentMargin: 0.2,
    preserveTopologyPortAnchors: true,
  }
  const unguardedSolver = new HighDensityForceImproveSolver(
    structuredClone(baseParams),
  )
  unguardedSolver.solve()
  const unguardedOutput = unguardedSolver.getOutput()
  const unguardedVias = unguardedOutput.flatMap((route) => route.vias)
  expect(Math.min(...unguardedVias.map(getPadCopperGap))).toBeLessThan(0.1)

  const foreignPad = createForeignPadObstacle()
  const foreignParams = {
    ...structuredClone(baseParams),
    inputSrj: createSrjWithObstacles([foreignPad]),
  }
  const serial = new Pipeline9HighDensityForceImproveSolver(
    structuredClone(foreignParams),
  )
  serial.solve()
  expect(serial.solved).toBeTrue()
  expect(serial.getOutput()).toEqual(routes)
  const serialVias = serial.getOutput().flatMap((route) => route.vias)
  expect(Math.min(...serialVias.map(getPadCopperGap))).toBeGreaterThanOrEqual(
    0.1,
  )

  const runtime = createPipeline9TestRuntime(2)
  try {
    const worker = new Pipeline9HighDensityForceImproveSolver(
      structuredClone(foreignParams),
    )
    await worker.solveAsync(runtime)
    expect(worker.solved).toBeTrue()
    expect(worker.getOutput()).toEqual(serial.getOutput())
    expect(worker.stats).toEqual(serial.stats)
  } finally {
    await runtime.dispose()
  }

  const sameNetPad: Obstacle = {
    ...foreignPad,
    connectedTo: ["pcb_smtpad_93", "bga_conn_013", "pcb_port_93"],
    circuitJsonMetadata: {
      pcb_smtpad_id: "pcb_smtpad_93",
      pcb_port_id: "pcb_port_93",
    },
  }
  const sameNetSolver = new Pipeline9HighDensityForceImproveSolver({
    ...structuredClone(baseParams),
    inputSrj: createSrjWithObstacles([sameNetPad]),
  })
  sameNetSolver.solve()
  expect(sameNetSolver.solved).toBeTrue()
  expect(sameNetSolver.getOutput()).toEqual(unguardedOutput)
})

const createOffsetViaRoute = (
  routeSpec: { connectionName: string; anchorX: number },
  via: Point2D,
): HighDensityRoute => ({
  connectionName: routeSpec.connectionName,
  rootConnectionName: routeSpec.connectionName,
  traceThickness: 0.1,
  viaDiameter: VIA_DIAMETER,
  route: [
    { x: routeSpec.anchorX, y: -3.38, z: 0 },
    { x: via.x, y: via.y, z: 0 },
    { x: via.x, y: via.y, z: 1 },
    { x: routeSpec.anchorX, y: -3.82, z: 1 },
  ],
  vias: [via],
})

const createSingleViaRoute = (via: Point2D): HighDensityRoute =>
  createOffsetViaRoute({ connectionName: "bga_conn_013", anchorX: 0.4 }, via)

const createDualPadBoardContext = () => {
  const { node } = createBgaNodeRoutes()
  const rightPad = createForeignPadObstacle()
  const leftPad: Obstacle = {
    type: "rect",
    layers: ["top"],
    center: { x: -0.1, y: -4 },
    width: PAD_SIZE,
    height: PAD_SIZE,
    connectedTo: ["pcb_smtpad_117", "connectivity_net500", "pcb_port_117"],
    circuitJsonMetadata: {
      pcb_smtpad_id: "pcb_smtpad_117",
      pcb_port_id: "pcb_port_117",
    },
  }
  const inputSrj = createSrjWithObstacles([rightPad, leftPad])
  const representedPadObstacleIndexes = new Set<number>()
  const staticCircuitJson = convertToCircuitJson(inputSrj, [], {
    originalSrj: inputSrj,
    includeOriginalConnections: true,
    representedPadObstacleIndexes,
  })
  return {
    node,
    inputSrj,
    staticCircuitJson,
    representedPadObstacleIndexes,
  }
}

test("validator keeps moves that reduce pad overlap", (): void => {
  const board = createDualPadBoardContext()
  // Original via overlaps rightPad (gap < 0); candidate escapes rightPad while
  // grazing leftPad with a smaller clearance shortfall (gap ~ 0.04 mm).
  const originalRoutes = [createSingleViaRoute({ x: 0.56, y: -3.84 })]
  const candidateRoutes = [createSingleViaRoute({ x: 0.25, y: -3.84 })]
  const resolveSample = createForceImproveViaPadValidator({
    inputSrj: board.inputSrj,
    staticCircuitJson: board.staticCircuitJson,
    representedPadObstacleIndexes: board.representedPadObstacleIndexes,
    hdRoutes: originalRoutes,
    fixedHdRoutes: [],
    nodeWithPortPoints: [board.node],
  })
  const resolved = resolveSample({
    routeIndexes: [0],
    originalRoutes,
    candidateRoutes,
    fixedRoutes: [],
    worsensFixedViaClearance: () => false,
  })
  expect(resolved).toBe(candidateRoutes)

  const collidingFixedRoute: HighDensityRoute = {
    connectionName: "preloaded_bus_lane",
    rootConnectionName: "preloaded_bus_lane",
    traceThickness: 0.1,
    viaDiameter: VIA_DIAMETER,
    route: [
      { x: 0.1, y: -3.84, z: 0 },
      { x: 0.35, y: -3.84, z: 0 },
    ],
    vias: [],
  }
  const blockedByFixedPeer = resolveSample({
    routeIndexes: [0],
    originalRoutes,
    candidateRoutes,
    fixedRoutes: [collidingFixedRoute],
    worsensFixedViaClearance: () => false,
  })
  expect(blockedByFixedPeer).toBeUndefined()
})

test("validator preserves pad overlap escape across coupled node siblings", (): void => {
  const board = createDualPadBoardContext()
  // Route 0 escapes a physical pad overlap into route 1's old slot while
  // route 1 shifts into a mild non-overlapping margin.
  const primarySpec = { connectionName: "bga_conn_013", anchorX: 0.5 }
  const neighborSpec = { connectionName: "neighbor_net", anchorX: 0.05 }
  const coupledOriginal = [
    createOffsetViaRoute(primarySpec, { x: 0.56, y: -3.84 }),
    createOffsetViaRoute(neighborSpec, { x: 0.36, y: -3.5 }),
  ]
  const coupledCandidate = [
    createOffsetViaRoute(primarySpec, { x: 0.36, y: -3.5 }),
    createOffsetViaRoute(neighborSpec, { x: 0.25, y: -3.84 }),
  ]
  const resolveCoupled = createForceImproveViaPadValidator({
    inputSrj: board.inputSrj,
    staticCircuitJson: board.staticCircuitJson,
    representedPadObstacleIndexes: board.representedPadObstacleIndexes,
    hdRoutes: coupledOriginal,
    fixedHdRoutes: [],
    nodeWithPortPoints: [board.node],
  })
  const coupledResult = resolveCoupled({
    routeIndexes: [0, 1],
    originalRoutes: coupledOriginal,
    candidateRoutes: coupledCandidate,
    fixedRoutes: [],
    worsensFixedViaClearance: () => false,
  })
  expect(coupledResult).toBe(coupledCandidate)
})
