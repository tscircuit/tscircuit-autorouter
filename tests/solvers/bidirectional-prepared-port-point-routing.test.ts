import { expect, test } from "bun:test"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import type {
  TinyHyperGraphProblem,
  TinyHyperGraphSolverOptions,
  TinyHyperGraphTopology,
} from "tiny-hypergraph/lib/core"
import { BidirectionalPreparedPortPointRoutingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/BidirectionalPreparedPortPointRoutingSolver"
import { TinyHypergraphPortPointPathingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/TinyHypergraphPortPointPathingSolver"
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

test("resolves a short hop behind 150-penalty boxed-in ports in hundreds of steps instead of flooding the mesh", () => {
  const grid = createGridMesh(40)
  const goalGx = 22
  const goalGy = 20
  const goalRegionId = grid.regionIdAt(goalGx, goalGy)

  for (const [edgeKey, ports] of [
    ...grid.horizontalBoundaryPorts.entries(),
    ...grid.verticalBoundaryPorts.entries(),
  ]) {
    void edgeKey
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

  const bidirectional = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  bidirectional.solve()

  expect(baseline.solved).toBe(true)
  expect(bidirectional.solved).toBe(true)
  expect(baseline.iterations).toBeGreaterThan(4_000)
  expect(bidirectional.iterations).toBeLessThan(600)
  expect(
    bidirectional.getBidirectionalRoutingStats().bidirectionalActivationCount,
  ).toBeGreaterThanOrEqual(1)
  expect(
    bidirectional.getBidirectionalRoutingStats()
      .bidirectionalCompletedRouteCount,
  ).toBe(1)
  expect(bidirectional.state.regionSegments[startRegionId]?.length).toBe(1)
  expect(bidirectional.state.regionSegments[goalRegionId]?.length).toBe(1)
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

  const bidirectional = new BidirectionalPreparedPortPointRoutingSolver(
    topology,
    problem,
    SOLVER_OPTIONS,
  )
  bidirectional.solve()

  expect(baseline.solved).toBe(true)
  expect(bidirectional.solved).toBe(true)
  expect(baseline.iterations).toBeGreaterThan(3_000)
  expect(bidirectional.iterations).toBeLessThan(600)
  const biStats = bidirectional.getBidirectionalRoutingStats()
  expect(biStats.bidirectionalFastOutOfCandidatesCount).toBeGreaterThanOrEqual(
    1,
  )
  expect(
    bidirectional.getSelectiveReripStats().selectiveRipCount,
  ).toBeGreaterThanOrEqual(1)
})

test("TinyHypergraphPortPointPathingSolver solves pipeline inputs with bidirectional prepared routing", () => {
  const params = structuredClone(portBridgeReproInput) as ConstructorParameters<
    typeof TinyHypergraphPortPointPathingSolver
  >[0]
  params.flags = {
    ...params.flags,
    USE_SELECTIVE_RERIP_ROUTING: true,
    USE_PREPARED_PORT_POINT_ROUTING: true,
  }

  const solver = new TinyHypergraphPortPointPathingSolver(params)
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)
  expect(solver.getOutput().nodesWithPortPoints.length).toBeGreaterThan(0)
})
