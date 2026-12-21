import { expect, test } from "bun:test"
import {
  BidirectionalPreparedPortPointRoutingSolver,
  DEFAULT_MAX_AUTO_ACTIVATION_PORT_COUNT,
  DEFAULT_MIN_AUTO_ACTIVATION_PORT_COUNT,
  shouldAutoActivateBidirectionalPreparedRouting,
} from "lib/solvers/PortPointPathingSolver/tinyhypergraph/BidirectionalPreparedPortPointRoutingSolver"
import { TinyHypergraphPortPointPathingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/TinyHypergraphPortPointPathingSolver"
import type {
  TinyHyperGraphProblem,
  TinyHyperGraphSolverOptions,
  TinyHyperGraphTopology,
} from "tiny-hypergraph/lib/core"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import portBridgeReproInput from "../../fixtures/features/portpointpathing/tinyhypergraph-port-bridge-repro-input.json"

type MutableMesh = {
  regionIncidentPorts: number[][]
  incidentPortRegion: number[][]
  regionWidth: number[]
  regionHeight: number[]
  regionCenterX: number[]
  regionCenterY: number[]
  regionAvailableZMask: number[]
  portX: number[]
  portY: number[]
  portZ: number[]
  portPenalties: Map<number, number>
  portSectionMask: number[]
}

function createGridMesh(
  gridSize: number,
  options: { blockedPocketCoords?: { gx: number; gy: number } } = {},
): {
  mesh: MutableMesh
  regionIdAt: (gx: number, gy: number) => number
  addPort: (
    x: number,
    y: number,
    z: number,
    regions: number[],
    opts?: { sectionMask?: number; penalty?: number },
  ) => number
  finalizeTopologyAndProblem: (
    routes: Array<{
      startPortId: number
      endPortId: number
      netId: number
    }>,
  ) => {
    topology: TinyHyperGraphTopology
    problem: TinyHyperGraphProblem
  }
  horizontalBoundaryPorts: Map<string, number[]>
  verticalBoundaryPorts: Map<string, number[]>
} {
  const regionIncidentPorts: number[][] = []
  const incidentPortRegion: number[][] = []
  const regionWidth: number[] = []
  const regionHeight: number[] = []
  const regionCenterX: number[] = []
  const regionCenterY: number[] = []
  const regionAvailableZMask: number[] = []
  const portX: number[] = []
  const portY: number[] = []
  const portZ: number[] = []
  const portSectionMask: number[] = []
  const portPenalties = new Map<number, number>()

  const regionIdAt = (gx: number, gy: number) => gy * gridSize + gx

  for (let gy = 0; gy < gridSize; gy++) {
    for (let gx = 0; gx < gridSize; gx++) {
      regionIncidentPorts.push([])
      regionWidth.push(2)
      regionHeight.push(2)
      regionCenterX.push(gx * 2)
      regionCenterY.push(gy * 2)
      regionAvailableZMask.push(3)
    }
  }

  const addPort = (
    x: number,
    y: number,
    z: number,
    regions: number[],
    opts: { sectionMask?: number; penalty?: number } = {},
  ): number => {
    const id = portX.length
    portX.push(x)
    portY.push(y)
    portZ.push(z)
    incidentPortRegion.push(regions)
    portSectionMask.push(opts.sectionMask ?? 1)
    if (opts.penalty !== undefined && opts.penalty > 0) {
      portPenalties.set(id, opts.penalty)
    }
    for (const regionId of regions) {
      regionIncidentPorts[regionId]!.push(id)
    }
    return id
  }

  const horizontalBoundaryPorts = new Map<string, number[]>()
  const verticalBoundaryPorts = new Map<string, number[]>()
  const pocket = options.blockedPocketCoords

  for (let gy = 0; gy < gridSize; gy++) {
    for (let gx = 0; gx < gridSize; gx++) {
      const r1 = regionIdAt(gx, gy)
      if (gx + 1 < gridSize) {
        const r2 = regionIdAt(gx + 1, gy)
        const touchesPocketEastSide =
          pocket !== undefined && gx === pocket.gx && gy === pocket.gy
        if (!touchesPocketEastSide) {
          const ports: number[] = []
          const isPocketWest =
            pocket !== undefined && gx + 1 === pocket.gx && gy === pocket.gy
          const offsets = isPocketWest ? [0] : [-0.4, 0.4]
          for (const dy of offsets) {
            ports.push(addPort(gx * 2 + 1, gy * 2 + dy, 0, [r1, r2]))
            if (!isPocketWest) {
              ports.push(addPort(gx * 2 + 1, gy * 2 + dy, 1, [r1, r2]))
            }
          }
          horizontalBoundaryPorts.set(`${gx},${gy}`, ports)
        }
      }

      if (gy + 1 < gridSize) {
        const r2 = regionIdAt(gx, gy + 1)
        const isPocketSouth =
          pocket !== undefined && gx === pocket.gx && gy + 1 === pocket.gy
        const isPocketNorth =
          pocket !== undefined && gx === pocket.gx && gy === pocket.gy
        const ports: number[] = []
        const offsets = isPocketSouth || isPocketNorth ? [0] : [-0.4, 0.4]
        for (const dx of offsets) {
          ports.push(addPort(gx * 2 + dx, gy * 2 + 1, 0, [r1, r2]))
          if (!isPocketSouth && !isPocketNorth) {
            ports.push(addPort(gx * 2 + dx, gy * 2 + 1, 1, [r1, r2]))
          }
        }
        verticalBoundaryPorts.set(`${gx},${gy}`, ports)
      }
    }
  }

  const angleForSlot = (portId: number, slot: number): number => {
    const regionId = incidentPortRegion[portId]![slot]!
    return Math.round(
      (Math.atan2(
        portY[portId]! - regionCenterY[regionId]!,
        portX[portId]! - regionCenterX[regionId]!,
      ) *
        18000) /
        Math.PI,
    )
  }

  const finalizeTopologyAndProblem = (
    routes: Array<{ startPortId: number; endPortId: number; netId: number }>,
  ) => {
    const portCount = portX.length
    const regionCount = regionIncidentPorts.length
    const portPenalty =
      portPenalties.size > 0 ? new Float64Array(portCount) : undefined
    if (portPenalty) {
      for (const [portId, penalty] of portPenalties) {
        portPenalty[portId] = penalty
      }
    }

    const topology: TinyHyperGraphTopology = {
      portCount,
      regionCount,
      regionIncidentPorts,
      incidentPortRegion,
      regionWidth: Float64Array.from(regionWidth),
      regionHeight: Float64Array.from(regionHeight),
      regionCenterX: Float64Array.from(regionCenterX),
      regionCenterY: Float64Array.from(regionCenterY),
      regionAvailableZMask: Int32Array.from(regionAvailableZMask),
      portAngleForRegion1: Int32Array.from({ length: portCount }, (_, port) =>
        angleForSlot(port, 0),
      ),
      portAngleForRegion2: Int32Array.from({ length: portCount }, (_, port) =>
        incidentPortRegion[port]!.length > 1
          ? angleForSlot(port, 1)
          : angleForSlot(port, 0),
      ),
      portX: Float64Array.from(portX),
      portY: Float64Array.from(portY),
      portZ: Int32Array.from(portZ),
    }

    const problem: TinyHyperGraphProblem = {
      routeCount: routes.length,
      routeStartPort: Int32Array.from(routes, (route) => route.startPortId),
      routeEndPort: Int32Array.from(routes, (route) => route.endPortId),
      routeNet: Int32Array.from(routes, (route) => route.netId),
      portSectionMask: Int8Array.from(portSectionMask),
      regionNetId: new Int32Array(regionCount).fill(-1),
      ...(portPenalty ? { portPenalty } : {}),
    }

    return { topology, problem }
  }

  return {
    mesh: {
      regionIncidentPorts,
      incidentPortRegion,
      regionWidth,
      regionHeight,
      regionCenterX,
      regionCenterY,
      regionAvailableZMask,
      portX,
      portY,
      portZ,
      portPenalties,
      portSectionMask,
    },
    regionIdAt,
    addPort,
    finalizeTopologyAndProblem,
    horizontalBoundaryPorts,
    verticalBoundaryPorts,
  }
}

const SOLVER_OPTIONS: TinyHyperGraphSolverOptions = {
  DISTANCE_TO_COST: 0.05,
  MAX_ITERATIONS: 200_000,
  OWNED_REGIONAL_HOP_FRONTIER: true,
  USE_SPARSE_CANDIDATE_STORAGE: false,
  RIP_THRESHOLD_RAMP_ATTEMPTS: 0,
  PARTIAL_RIP_ENABLED: false,
  OUTSIDE_IN_ROUTING: false,
  ACCEPT_BEST_SOLUTION_ON_TIMEOUT: true,
}

function getSolvedObjectiveCost(
  solver: PreparedPortPointRoutingSolver,
): number {
  let totalRegionCost = 0
  let totalDistanceCost = 0
  for (let regionId = 0; regionId < solver.topology.regionCount; regionId++) {
    const regionSegments = solver.state.regionSegments[regionId] ?? []
    totalRegionCost +=
      (solver.state.regionIntersectionCaches[regionId]?.existingRegionCost ??
        0) +
      regionSegments.length * solver.state.regionCongestionCost[regionId]!
    for (const [, fromPortId, toPortId] of regionSegments) {
      const dx =
        solver.topology.portX[fromPortId]! - solver.topology.portX[toPortId]!
      const dy =
        solver.topology.portY[fromPortId]! - solver.topology.portY[toPortId]!
      totalDistanceCost += Math.hypot(dx, dy) * solver.DISTANCE_TO_COST
    }
  }
  let totalPortPenalty = 0
  for (let portId = 0; portId < solver.topology.portCount; portId++) {
    if (solver.state.portAssignment[portId] !== -1) {
      totalPortPenalty += solver.problem.portPenalty?.[portId] ?? 0
    }
  }
  return totalRegionCost + totalDistanceCost + totalPortPenalty
}

test("preserves bit-for-bit PreparedPortPointRoutingSolver parity below MIN_AUTO_ACTIVATION_PORT_COUNT", () => {
  const grid = createGridMesh(24)
  const startPortId = grid.addPort(8, 24, 0, [grid.regionIdAt(4, 12)], {
    sectionMask: 0,
  })
  const goalPortId = grid.addPort(40, 24, 0, [grid.regionIdAt(20, 12)], {
    sectionMask: 0,
    penalty: 150,
  })

  const { topology, problem } = grid.finalizeTopologyAndProblem([
    { startPortId, endPortId: goalPortId, netId: 0 },
  ])
  expect(topology.portCount).toBeLessThan(250_000)

  const setCongestionWall = (solver: PreparedPortPointRoutingSolver) => {
    for (let gy = 9; gy <= 15; gy++) {
      solver.state.regionCongestionCost[grid.regionIdAt(12, gy)] = 10
    }
  }

  const baseline = new PreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  setCongestionWall(baseline)
  baseline.solve()

  const bidirectionalDefault = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  setCongestionWall(bidirectionalDefault)
  bidirectionalDefault.solve()

  expect(baseline.solved).toBe(true)
  expect(bidirectionalDefault.solved).toBe(true)
  expect(
    bidirectionalDefault.getBidirectionalRoutingStats()
      .bidirectionalActivationCount,
  ).toBe(0)
  expect(bidirectionalDefault.iterations).toBe(baseline.iterations)
  expect(bidirectionalDefault.state.regionSegments).toEqual(
    baseline.state.regionSegments,
  )
})

test("resolves a short hop behind 150-penalty boxed-in ports without flooding the mesh and matches optimal cost", () => {
  const grid = createGridMesh(40)
  const goalGx = 22
  const goalGy = 20
  const goalRegionId = grid.regionIdAt(goalGx, goalGy)

  for (const [, ports] of [
    ...grid.horizontalBoundaryPorts.entries(),
    ...grid.verticalBoundaryPorts.entries(),
  ]) {
    for (const portId of ports) {
      if (grid.mesh.incidentPortRegion[portId]!.includes(goalRegionId)) {
        grid.mesh.portPenalties.set(portId, 150)
      }
    }
  }

  const startRegionId = grid.regionIdAt(20, 20)
  const startPortId = grid.addPort(40, 40, 0, [startRegionId], {
    sectionMask: 0,
  })
  const goalPortId = grid.addPort(44, 40, 0, [goalRegionId], {
    sectionMask: 0,
    penalty: 150,
  })

  const { topology, problem } = grid.finalizeTopologyAndProblem([
    { startPortId, endPortId: goalPortId, netId: 0 },
  ])

  const baseline = new PreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  baseline.solve()

  const bidirectionalDefault = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  bidirectionalDefault.MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  bidirectionalDefault.solve()

  const bidirectionalLowThreshold =
    new BidirectionalPreparedPortPointRoutingSolver(
      topology,
      problem,
      SOLVER_OPTIONS,
    )
  bidirectionalLowThreshold.MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  bidirectionalLowThreshold.STALL_STEP_THRESHOLD = 256
  bidirectionalLowThreshold.POST_MEETING_EXPANSION_BUDGET = 64
  bidirectionalLowThreshold.solve()

  expect(baseline.solved).toBe(true)
  expect(bidirectionalDefault.solved).toBe(true)
  expect(bidirectionalLowThreshold.solved).toBe(true)

  expect(baseline.iterations).toBeGreaterThan(20_000)
  expect(bidirectionalDefault.iterations).toBeLessThan(3_500)
  expect(bidirectionalLowThreshold.iterations).toBeLessThan(350)

  const baselineCost = getSolvedObjectiveCost(baseline)
  expect(getSolvedObjectiveCost(bidirectionalDefault)).toBeCloseTo(
    baselineCost,
    9,
  )
  expect(getSolvedObjectiveCost(bidirectionalLowThreshold)).toBeCloseTo(
    baselineCost,
    9,
  )
  expect(
    bidirectionalDefault.getBidirectionalRoutingStats()
      .bidirectionalActivationCount,
  ).toBeGreaterThanOrEqual(1)
  expect(
    bidirectionalDefault.getBidirectionalRoutingStats()
      .bidirectionalCompletedRouteCount,
  ).toBe(1)
  expect(bidirectionalDefault.state.regionSegments[startRegionId]?.length).toBe(
    1,
  )
  expect(bidirectionalDefault.state.regionSegments[goalRegionId]?.length).toBe(
    1,
  )
})

test("exhausts dynamically sealed single-layer goal pockets quickly to trigger selective rerip", () => {
  const pocket = { gx: 22, gy: 20 }
  const grid = createGridMesh(36, { blockedPocketCoords: pocket })
  const pocketRegionId = grid.regionIdAt(pocket.gx, pocket.gy)
  grid.mesh.regionAvailableZMask[pocketRegionId] = 1

  const blockerStartRegionId = grid.regionIdAt(pocket.gx, pocket.gy - 1)
  const blockerEndRegionId = grid.regionIdAt(pocket.gx, pocket.gy + 1)
  const blockerStartPortId = grid.addPort(
    pocket.gx * 2,
    (pocket.gy - 1) * 2 - 0.5,
    0,
    [blockerStartRegionId],
    { sectionMask: 0 },
  )
  const blockerEndPortId = grid.addPort(
    pocket.gx * 2,
    (pocket.gy + 1) * 2 + 0.5,
    0,
    [blockerEndRegionId],
    { sectionMask: 0 },
  )

  const shortStartRegionId = grid.regionIdAt(pocket.gx - 2, pocket.gy)
  const shortStartPortId = grid.addPort(
    (pocket.gx - 2) * 2,
    pocket.gy * 2,
    0,
    [shortStartRegionId],
    { sectionMask: 0 },
  )
  const shortGoalPortId = grid.addPort(
    pocket.gx * 2 + 0.5,
    pocket.gy * 2,
    0,
    [pocketRegionId],
    { sectionMask: 0 },
  )

  const { topology, problem } = grid.finalizeTopologyAndProblem([
    { startPortId: blockerStartPortId, endPortId: blockerEndPortId, netId: 0 },
    { startPortId: shortStartPortId, endPortId: shortGoalPortId, netId: 1 },
  ])

  const baseline = new PreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  baseline.solve()

  const bidirectionalDefault = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  bidirectionalDefault.MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  bidirectionalDefault.solve()

  const bidirectionalLowThreshold =
    new BidirectionalPreparedPortPointRoutingSolver(
      topology,
      problem,
      SOLVER_OPTIONS,
    )
  bidirectionalLowThreshold.MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  bidirectionalLowThreshold.STALL_STEP_THRESHOLD = 256
  bidirectionalLowThreshold.solve()

  expect(baseline.solved).toBe(true)
  expect(bidirectionalDefault.solved).toBe(true)
  expect(bidirectionalLowThreshold.solved).toBe(true)

  expect(baseline.iterations).toBeGreaterThan(18_000)
  expect(bidirectionalDefault.iterations).toBeLessThan(3_000)
  expect(bidirectionalLowThreshold.iterations).toBeLessThan(350)

  const biStats = bidirectionalDefault.getBidirectionalRoutingStats()
  expect(biStats.bidirectionalFastOutOfCandidatesCount).toBeGreaterThanOrEqual(
    1,
  )
  expect(
    bidirectionalDefault.getSelectiveReripStats().selectiveRipCount,
  ).toBeGreaterThanOrEqual(1)
  expect(
    bidirectionalLowThreshold.getBidirectionalRoutingStats()
      .bidirectionalFastOutOfCandidatesCount,
  ).toBeGreaterThanOrEqual(1)
  expect(
    bidirectionalLowThreshold.getSelectiveReripStats().selectiveRipCount,
  ).toBeGreaterThanOrEqual(1)
})

test("preserves exact minimum-cost detour around congested regions when bidirectional mode activates", () => {
  const grid = createGridMesh(24)
  const startRegionId = grid.regionIdAt(4, 12)
  const goalRegionId = grid.regionIdAt(20, 12)

  const startPortId = grid.addPort(8, 24, 0, [startRegionId], {
    sectionMask: 0,
  })
  const goalPortId = grid.addPort(40, 24, 0, [goalRegionId], {
    sectionMask: 0,
    penalty: 150,
  })

  const { topology, problem } = grid.finalizeTopologyAndProblem([
    { startPortId, endPortId: goalPortId, netId: 0 },
  ])

  const setCongestionWall = (solver: PreparedPortPointRoutingSolver) => {
    for (let gy = 9; gy <= 15; gy++) {
      solver.state.regionCongestionCost[grid.regionIdAt(12, gy)] = 10
    }
  }

  const baseline = new PreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  setCongestionWall(baseline)
  baseline.solve()

  const bidirectional = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  bidirectional.MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  bidirectional.STALL_STEP_THRESHOLD = 16
  setCongestionWall(bidirectional)
  bidirectional.solve()

  expect(baseline.solved).toBe(true)
  expect(bidirectional.solved).toBe(true)
  expect(
    bidirectional.getBidirectionalRoutingStats().bidirectionalActivationCount,
  ).toBeGreaterThanOrEqual(1)

  const baselineCost = getSolvedObjectiveCost(baseline)
  const bidirectionalCost = getSolvedObjectiveCost(bidirectional)
  expect(bidirectionalCost).toBeCloseTo(baselineCost, 9)

  // Verify the route took the clean detour rather than paying the 10-cost wall.
  let wallSegments = 0
  for (let gy = 9; gy <= 15; gy++) {
    wallSegments +=
      bidirectional.state.regionSegments[grid.regionIdAt(12, gy)]?.length ?? 0
  }
  expect(wallSegments).toBe(0)
})

test("final-route fallback solver rips movable initial assignments cleanly when bidirectional routing is active", () => {
  const pocket = { gx: 12, gy: 10 }
  const grid = createGridMesh(20, { blockedPocketCoords: pocket })
  const pocketRegionId = grid.regionIdAt(pocket.gx, pocket.gy)
  grid.mesh.regionAvailableZMask[pocketRegionId] = 1

  const blockerStartRegionId = grid.regionIdAt(pocket.gx, pocket.gy - 1)
  const blockerEndRegionId = grid.regionIdAt(pocket.gx, pocket.gy + 1)
  const blockerStartPortId = grid.addPort(
    pocket.gx * 2,
    (pocket.gy - 1) * 2 - 0.5,
    0,
    [blockerStartRegionId],
    { sectionMask: 0 },
  )
  const blockerEndPortId = grid.addPort(
    pocket.gx * 2,
    (pocket.gy + 1) * 2 + 0.5,
    0,
    [blockerEndRegionId],
    { sectionMask: 0 },
  )

  const shortStartRegionId = grid.regionIdAt(4, pocket.gy)
  const shortStartPortId = grid.addPort(
    8,
    pocket.gy * 2,
    0,
    [shortStartRegionId],
    { sectionMask: 0 },
  )
  const shortGoalPortId = grid.addPort(
    pocket.gx * 2 + 0.5,
    pocket.gy * 2,
    0,
    [pocketRegionId],
    { sectionMask: 0 },
  )

  const southBoundaryPortId = grid.verticalBoundaryPorts.get(
    `${pocket.gx},${pocket.gy - 1}`,
  )![0]!
  const northBoundaryPortId = grid.verticalBoundaryPorts.get(
    `${pocket.gx},${pocket.gy}`,
  )![0]!

  const { topology, problem } = grid.finalizeTopologyAndProblem([
    { startPortId: blockerStartPortId, endPortId: blockerEndPortId, netId: 0 },
    { startPortId: shortStartPortId, endPortId: shortGoalPortId, netId: 1 },
  ])
  problem.initialAssignments = [
    {
      routeId: 0,
      regionId: blockerStartRegionId,
      fromPortId: blockerStartPortId,
      toPortId: southBoundaryPortId,
    },
    {
      routeId: 0,
      regionId: pocketRegionId,
      fromPortId: southBoundaryPortId,
      toPortId: northBoundaryPortId,
    },
    {
      routeId: 0,
      regionId: blockerEndRegionId,
      fromPortId: northBoundaryPortId,
      toPortId: blockerEndPortId,
    },
  ]

  const solver = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    {
      ...SOLVER_OPTIONS,
      MAX_ITERATIONS: 5,
      GREEDY_FINAL_ROUTE_ITERS: 4,
      ACCEPT_BEST_SOLUTION_ON_TIMEOUT: true,
    },
  )
  solver.MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  solver.STALL_STEP_THRESHOLD = 16
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)
  expect(solver.stats.acceptedGreedyFinalRouteOnTimeout).toBe(true)
  expect(solver.stats.finalRoutingStrategy).toBe("congestion-aware")
  expect(solver.state.unroutedRoutes).toHaveLength(0)
})

test("TinyHypergraphPortPointPathingSolver gates bidirectional routing to the 4M-budget port tier and supports explicit activation", () => {
  expect(DEFAULT_MIN_AUTO_ACTIVATION_PORT_COUNT).toBe(250_000)
  expect(DEFAULT_MAX_AUTO_ACTIVATION_PORT_COUNT).toBe(375_000)
  expect(shouldAutoActivateBidirectionalPreparedRouting(249_999)).toBe(false)
  expect(shouldAutoActivateBidirectionalPreparedRouting(250_000)).toBe(true)
  expect(shouldAutoActivateBidirectionalPreparedRouting(330_969)).toBe(true)
  expect(shouldAutoActivateBidirectionalPreparedRouting(375_000)).toBe(false)
  expect(shouldAutoActivateBidirectionalPreparedRouting(566_592)).toBe(false)

  const defaultParams = structuredClone(
    portBridgeReproInput,
  ) as ConstructorParameters<typeof TinyHypergraphPortPointPathingSolver>[0]
  defaultParams.flags = {
    ...defaultParams.flags,
    USE_SELECTIVE_RERIP_ROUTING: true,
    USE_PREPARED_PORT_POINT_ROUTING: true,
  }
  const defaultSolver = new TinyHypergraphPortPointPathingSolver(defaultParams)
  defaultSolver.solve()
  const defaultSolveGraph = (
    defaultSolver as unknown as {
      tinyPipelineSolver: {
        getSolver: (name: string) => PreparedPortPointRoutingSolver | undefined
      }
    }
  ).tinyPipelineSolver.getSolver("solveGraph")
  expect(defaultSolver.solved).toBe(true)
  expect(defaultSolveGraph).toBeInstanceOf(PreparedPortPointRoutingSolver)
  expect(defaultSolveGraph).not.toBeInstanceOf(
    BidirectionalPreparedPortPointRoutingSolver,
  )

  const forcedParams = structuredClone(
    portBridgeReproInput,
  ) as ConstructorParameters<typeof TinyHypergraphPortPointPathingSolver>[0]
  forcedParams.flags = {
    ...forcedParams.flags,
    USE_SELECTIVE_RERIP_ROUTING: true,
    USE_PREPARED_PORT_POINT_ROUTING: true,
    USE_BIDIRECTIONAL_PREPARED_PORT_POINT_ROUTING: true,
  }

  const solver = new TinyHypergraphPortPointPathingSolver(forcedParams)
  solver.solve()
  const forcedSolveGraph = (
    solver as unknown as {
      tinyPipelineSolver: {
        getSolver: (name: string) => PreparedPortPointRoutingSolver | undefined
      }
    }
  ).tinyPipelineSolver.getSolver("solveGraph")

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)
  expect(forcedSolveGraph).toBeInstanceOf(
    BidirectionalPreparedPortPointRoutingSolver,
  )
  expect(solver.getOutput().nodesWithPortPoints.length).toBeGreaterThan(0)
})
