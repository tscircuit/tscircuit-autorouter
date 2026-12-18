import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import { Pipeline9HighDensitySolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensitySolver"
import { Pipeline9RegionalFallbackSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9RegionalFallbackSolver"
import {
  createRegionalFallbackProblem,
  type FixedRouteSection,
  resolveFixedRouteSectionReplacement,
} from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/pipeline9RegionalFallback"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"

const createFallbackNode = (id: string, centerY = 0): NodeWithPortPoints => {
  const portPoints = [
    {
      x: -1,
      y: centerY - 0.3,
      z: 0,
      connectionName: "net.SIG_mst0",
      rootConnectionName: "net.SIG",
    },
    {
      x: 1,
      y: centerY + 0.3,
      z: 0,
      connectionName: "net.SIG_mst0",
      rootConnectionName: "net.SIG",
    },
  ]
  return {
    capacityMeshNodeId: id,
    center: { x: 0, y: centerY },
    width: 2,
    height: 2,
    availableZ: [0, 1],
    portPoints,
    portPointsInPairs: [[portPoints[0]!, portPoints[1]!]],
  }
}

const createPreloadedFixedRoute = (): PreloadedHighDensityRoute => ({
  connectionName: "net.DVDD_1V1_fixed_29_9_hypergraph_fixed_0",
  rootConnectionName: "net.DVDD_1V1",
  preloadedTraceIndex: 29,
  preloadedRouteIndex: 9,
  preloadedRoutePositionStart: 0,
  preloadedRoutePositionEnd: 1,
  traceThickness: 0.15,
  viaDiameter: 0.3,
  route: [
    { x: -3, y: 0, z: 0 },
    { x: 3, y: 0, z: 0 },
  ],
  vias: [],
})

const runSolverWithMockedFallbackOutput = ({
  fallbackOutput,
  nodes = [createFallbackNode("cmn_target")],
  fixedRoute = createPreloadedFixedRoute(),
}: {
  fallbackOutput: HighDensityRoute[]
  nodes?: NodeWithPortPoints[]
  fixedRoute?: PreloadedHighDensityRoute
}) => {
  const solver = new Pipeline9HighDensitySolver({
    nodePortPoints: nodes,
    fixedHdRoutes: [fixedRoute],
    connMap: new ConnectivityMap({
      connectivity_sig: ["net.SIG_mst0", "net.SIG"],
      connectivity_pwr: [
        fixedRoute.connectionName,
        fixedRoute.rootConnectionName!,
        "net.DVDD_1V1_mst0",
      ],
    }),
    obstacles: [],
    layerCount: 2,
    viaDiameter: 0.3,
    traceWidth: 0.15,
    obstacleMargin: 0.15,
    effort: 1,
  })

  // Step until the first node enters B01, then simulate B01 failing into a
  // solved regional fallback returning the controlled multi-route output.
  while (!solver.solved && !solver.failed && !solver.activeB01Solver) {
    solver.step()
  }
  expect(solver.activeB01Solver).not.toBeNull()
  solver.activeB01Solver!.failed = true
  solver.activeB01Solver!.error = "simulated B01 failure"
  solver.step()
  expect(solver.activeFallbackSolver).not.toBeNull()

  const fallbackSolver = solver.activeFallbackSolver!
  fallbackSolver.step = () => {
    fallbackSolver.solved = true
    fallbackSolver.failed = false
  }
  fallbackSolver.getOutput = () => fallbackOutput

  solver.solve()
  return solver
}

test("Pipeline9 regional fallback stitches chained multi-segment replacements for a fixed route without failing subsequent nodes", () => {
  const fixedRoute = createPreloadedFixedRoute()
  const nextNode: NodeWithPortPoints = {
    capacityMeshNodeId: "cmn_subsequent",
    center: { x: 10, y: 10 },
    width: 2,
    height: 2,
    availableZ: [0, 1],
    portPoints: [
      {
        x: 9,
        y: 10,
        z: 0,
        connectionName: "net.OTHER_mst0",
        rootConnectionName: "net.OTHER",
      },
      {
        x: 11,
        y: 10,
        z: 0,
        connectionName: "net.OTHER_mst0",
        rootConnectionName: "net.OTHER",
      },
    ],
  }

  const solver = runSolverWithMockedFallbackOutput({
    nodes: [nextNode, createFallbackNode("cmn_target")],
    fixedRoute,
    fallbackOutput: [
      {
        connectionName: "net.SIG_mst0",
        rootConnectionName: "net.SIG",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: -0.3, z: 0 },
          { x: 1, y: 0.3, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: 0, z: 0 },
          { x: -0.4, y: -0.8, z: 0 },
          { x: 0, y: -0.8, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 0, z: 0 },
          { x: 0.4, y: -0.8, z: 0 },
          { x: 0, y: -0.8, z: 0 },
        ],
        vias: [],
      },
    ],
  })

  expect(solver.failed).toBeFalse()
  expect(solver.solved).toBeTrue()
  expect(solver.error).toBeNull()
  expect(solver.routes.map((route) => route.connectionName).sort()).toEqual([
    "net.OTHER_mst0",
    "net.SIG_mst0",
  ])

  const updatedFixed = solver.getUpdatedFixedHdRoutes()
  expect(updatedFixed).toHaveLength(1)
  expect(updatedFixed[0]!.route[0]).toEqual({ x: -3, y: 0, z: 0 })
  expect(updatedFixed[0]!.route.at(-1)).toEqual({ x: 3, y: 0, z: 0 })
  expect(updatedFixed[0]!.route).toContainEqual({ x: 0, y: -0.8, z: 0 })
})

test("Pipeline9 regional fallback selects the spanning replacement when duplicate/partial routes are emitted for a fixed route", () => {
  const fixedRoute = createPreloadedFixedRoute()
  const solver = runSolverWithMockedFallbackOutput({
    fixedRoute,
    fallbackOutput: [
      {
        connectionName: "net.SIG_mst0",
        rootConnectionName: "net.SIG",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: -0.3, z: 0 },
          { x: 1, y: 0.3, z: 0 },
        ],
        vias: [],
      },
      // Incomplete / drifted partial route
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: 0, z: 0 },
          { x: 0.2, y: 0.7, z: 0 },
        ],
        vias: [],
      },
      // Reversed full replacement spanning end -> start
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 1, y: 0, z: 0 },
          { x: 0, y: -0.8, z: 0 },
          { x: -1, y: 0, z: 0 },
        ],
        vias: [],
      },
    ],
  })

  expect(solver.failed).toBeFalse()
  expect(solver.solved).toBeTrue()
  const updatedFixed = solver.getUpdatedFixedHdRoutes()
  expect(updatedFixed).toHaveLength(1)
  expect(updatedFixed[0]!.route).toEqual([
    { x: -3, y: 0, z: 0 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: -0.8, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 3, y: 0, z: 0 },
  ])
})

test("Pipeline9 regional fallback keeps original fixed copper unchanged when multiple replacement fragments do not span the section", () => {
  const fixedRoute = createPreloadedFixedRoute()
  const solver = runSolverWithMockedFallbackOutput({
    fixedRoute,
    fallbackOutput: [
      // Routed safely on z=1 so it does not conflict with the original z=0 fixed trace
      {
        connectionName: "net.SIG_mst0",
        rootConnectionName: "net.SIG",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: -0.3, z: 0 },
          { x: -0.8, y: -0.6, z: 0 },
          { x: -0.8, y: -0.6, z: 1 },
          { x: 0.8, y: 0.6, z: 1 },
          { x: 0.8, y: 0.6, z: 0 },
          { x: 1, y: 0.3, z: 0 },
        ],
        vias: [
          { x: -0.8, y: -0.6 },
          { x: 0.8, y: 0.6 },
        ],
      },
      // Two disconnected stubs that cannot form a continuous path from -1 to +1
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: 0, z: 0 },
          { x: -0.6, y: 0, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 0.6, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
        vias: [],
      },
    ],
  })

  expect(solver.failed).toBeFalse()
  expect(solver.solved).toBeTrue()
  expect(solver.getUpdatedFixedHdRoutes()).toEqual([fixedRoute])
})

test("resolveFixedRouteSectionReplacement stitches across interior junction and via while trimming dangling stubs", () => {
  const sourceRoute: PreloadedHighDensityRoute = {
    connectionName: "net.DVDD_1V1_fixed_29_9_hypergraph_fixed_0",
    rootConnectionName: "net.DVDD_1V1",
    preloadedTraceIndex: 29,
    preloadedRouteIndex: 9,
    traceThickness: 0.15,
    viaDiameter: 0.3,
    route: [
      { x: -3, y: 0, z: 0 },
      { x: 3, y: 0, z: 1 },
    ],
    vias: [],
  }
  const section: FixedRouteSection = {
    sourceRoutes: [sourceRoute],
    start: { segmentIndex: 0, point: { x: -1, y: 0, z: 0 } },
    end: { segmentIndex: 0, point: { x: 1, y: 0, z: 1 } },
  }

  const resolved = resolveFixedRouteSectionReplacement(section, [
    {
      connectionName: sourceRoute.connectionName,
      rootConnectionName: sourceRoute.rootConnectionName,
      traceThickness: 0.15,
      viaDiameter: 0.3,
      route: [
        { x: -1, y: 0, z: 0 },
        { x: -0.2, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 1 },
        // Dangling same-net stub past the junction
        { x: 0, y: 0.8, z: 1 },
      ],
      vias: [{ x: 0, y: 0 }],
    },
    {
      connectionName: sourceRoute.connectionName,
      rootConnectionName: sourceRoute.rootConnectionName,
      traceThickness: 0.15,
      viaDiameter: 0.3,
      route: [
        { x: 1, y: 0, z: 1 },
        { x: 0.5, y: 0, z: 1 },
        { x: 0, y: 0, z: 1 },
      ],
      vias: [],
    },
  ])

  expect(resolved).not.toBeNull()
  expect(resolved!.route).toEqual([
    { x: -1, y: 0, z: 0 },
    { x: -0.2, y: 0, z: 0 },
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0.5, y: 0, z: 1 },
    { x: 1, y: 0, z: 1 },
  ])
  expect(resolved!.vias).toEqual([{ x: 0, y: 0 }])
})

test("Pipeline9RegionalFallbackSolver normalizes chained fixed-route replacements before cleanup and rejects disconnected fragments", () => {
  const fixedRoute = createPreloadedFixedRoute()
  const node = createFallbackNode("cmn_validator")
  const problem = createRegionalFallbackProblem(node, [fixedRoute])
  const solver = new Pipeline9RegionalFallbackSolver({
    nodeWithPortPoints: problem.nodeWithPortPoints,
    colorMap: {},
    connMap: new ConnectivityMap({
      connectivity_sig: ["net.SIG_mst0", "net.SIG"],
      connectivity_pwr: [
        fixedRoute.connectionName,
        fixedRoute.rootConnectionName!,
      ],
    }),
    viaDiameter: 0.3,
    traceWidth: 0.15,
    obstacleMargin: 0.15,
    effort: 1,
    obstacles: [],
    boardObstacles: [],
    fixedHdRoutes: problem.fixedObstacleRoutes,
    fixedRouteSectionsByConnectionName:
      problem.fixedRouteSectionsByConnectionName,
    movablePreloadedConnectionNames: new Set([fixedRoute.connectionName]),
    layerCount: 2,
  })

  const validateCandidate = (
    solver as unknown as {
      validateCandidateWithCleanup: (routes: HighDensityRoute[]) => boolean
    }
  ).validateCandidateWithCleanup.bind(solver)

  const newSigRoute: HighDensityRoute = {
    connectionName: "net.SIG_mst0",
    rootConnectionName: "net.SIG",
    traceThickness: 0.15,
    viaDiameter: 0.3,
    route: [
      { x: -1, y: -0.3, z: 0 },
      { x: -0.8, y: -0.3, z: 0 },
      { x: -0.8, y: -0.3, z: 1 },
      { x: 0.8, y: 0.3, z: 1 },
      { x: 0.8, y: 0.3, z: 0 },
      { x: 1, y: 0.3, z: 0 },
    ],
    vias: [
      { x: -0.8, y: -0.3 },
      { x: 0.8, y: 0.3 },
    ],
  }

  // Disconnected fragments for the fixed section must be rejected during
  // candidate validation so the portfolio can select another valid solution.
  expect(
    validateCandidate([
      newSigRoute,
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: 0, z: 0 },
          { x: -0.5, y: 0, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 0.5, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
        vias: [],
      },
    ]),
  ).toBeFalse()

  // Chained segments spanning start -> mid -> end must normalize to a single
  // continuous replacement before force improvement and DRC repair.
  expect(
    validateCandidate([
      newSigRoute,
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: 0, z: 0 },
          { x: 0, y: 0, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 0, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
        vias: [],
      },
    ]),
  ).toBeTrue()

  const normalizedFixedOutputs = solver
    .getOutput()
    .filter((route) => route.connectionName === fixedRoute.connectionName)
  expect(normalizedFixedOutputs).toHaveLength(1)
  expect(normalizedFixedOutputs[0]!.route[0]).toEqual({ x: -1, y: 0, z: 0 })
  expect(normalizedFixedOutputs[0]!.route.at(-1)).toEqual({ x: 1, y: 0, z: 0 })
})

test("Pipeline9 regional fallback still detects copper conflicts against unchanged fixed copper when fragments are unresolvable", () => {
  const fixedRoute = createPreloadedFixedRoute()
  const solver = runSolverWithMockedFallbackOutput({
    fixedRoute,
    fallbackOutput: [
      // Crosses directly through the original z=0 fixed trace at (0, 0)
      {
        connectionName: "net.SIG_mst0",
        rootConnectionName: "net.SIG",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: -0.3, z: 0 },
          { x: 1, y: 0.3, z: 0 },
        ],
        vias: [],
      },
      // Two disconnected stubs that cannot replace the fixed section
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -1, y: 0, z: 0 },
          { x: -0.6, y: 0, z: 0 },
        ],
        vias: [],
      },
      {
        connectionName: fixedRoute.connectionName,
        rootConnectionName: fixedRoute.rootConnectionName,
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: 0.6, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
        vias: [],
      },
    ],
  })

  // The conflict detector promotes the conflicting fixed route and re-runs
  // regional fallback cleanly with the real solver rather than silently
  // accepting a short circuit.
  expect(solver.failed).toBeFalse()
  expect(solver.solved).toBeTrue()
  expect(solver.stats.promotedFallbackAttemptCount).toBe(1)
})
