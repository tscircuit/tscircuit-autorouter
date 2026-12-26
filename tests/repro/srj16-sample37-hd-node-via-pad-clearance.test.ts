import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib"
import { evaluateIntraNodeBoardCopperDrc } from "lib/solvers/HyperHighDensitySolver/evaluateIntraNodeBoardCopperDrc"
import { GrowShrinkHighDensityIntraNodeSolver } from "lib/solvers/HyperHighDensitySolver/GrowShrinkHighDensityIntraNodeSolver/GrowShrinkHighDensityIntraNodeSolver"
import { MultiHeadPolyLineIntraNodeSolver3WithDrcValidation } from "lib/solvers/HyperHighDensitySolver/MultiHeadPolyLineIntraNodeSolver3WithDrcValidation"
import {
  allPolyLinesClearForeignCopper,
  buildForeignObstaclesByConnection,
  type ObstacleProjectionContext,
} from "lib/solvers/HyperHighDensitySolver/projectPolyLinesAwayFromForeignCopper"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import type { Obstacle } from "lib/types"
import type {
  HighDensityIntraNodeRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import {
  loadScenarioBySampleNumber,
  toSimpleRouteJson,
} from "../../scripts/benchmark/scenarios"

type CapturedHdNodeInput = {
  nodeWithPortPoints: NodeWithPortPoints
  obstacles: Obstacle[]
  colorMap: Record<string, string>
  connMapNetMap: Record<string, string[]>
  traceWidth: number
  viaDiameter: number
  viaHoleDiameter: number
  obstacleMargin: number
  effort: number
  layerCount: number
  allowBlindAndBuriedVias: boolean
  minViaHoleEdgeToViaHoleEdgeClearance: number
}

const getViaToRectPadGap = (
  via: { x: number; y: number; viaDiameter: number },
  pad: Obstacle,
): number => {
  const halfW = pad.width / 2
  const halfH = pad.height / 2
  const dx = Math.max(
    pad.center.x - halfW - via.x,
    0,
    via.x - (pad.center.x + halfW),
  )
  const dy = Math.max(
    pad.center.y - halfH - via.y,
    0,
    via.y - (pad.center.y + halfH),
  )
  return Math.hypot(dx, dy) - via.viaDiameter / 2
}

const findForeignPadViaViolations = (
  routes: HighDensityIntraNodeRoute[],
  obstacles: Obstacle[],
  connMap: ConnectivityMap,
  requiredClearance: number,
) => {
  const violations: Array<{
    connectionName: string
    obstacleId?: string
    x: number
    y: number
    gap: number
  }> = []
  for (const route of routes) {
    for (const via of route.vias) {
      for (const obstacle of obstacles) {
        if (isObstacleConnectedToRoute(obstacle, route, connMap)) continue
        const gap = getViaToRectPadGap(
          { x: via.x, y: via.y, viaDiameter: route.viaDiameter },
          obstacle,
        )
        if (gap < requiredClearance - 1e-6) {
          violations.push({
            connectionName: route.connectionName,
            obstacleId: obstacle.obstacleId,
            x: via.x,
            y: via.y,
            gap,
          })
        }
      }
    }
  }
  return violations
}

test("srj16 sample 37 high-density node solver keeps vias clear of foreign BGA pads", () => {
  const raw = gunzipSync(
    new Uint8Array(
      readFileSync(
        new URL(
          "../fixtures/assets/srj16-sample37-hd-node-via-pad.json.gz",
          import.meta.url,
        ),
      ),
    ),
  ).toString("utf8")
  const input = JSON.parse(raw) as CapturedHdNodeInput
  const connMap = new ConnectivityMap(input.connMapNetMap)

  const solver = new GrowShrinkHighDensityIntraNodeSolver({
    nodeWithPortPoints: input.nodeWithPortPoints,
    obstacles: input.obstacles,
    colorMap: input.colorMap,
    connMap,
    fixedHdRoutes: [],
    preservePhysicalGeometry: false,
    traceWidth: input.traceWidth,
    viaDiameter: input.viaDiameter,
    viaHoleDiameter: input.viaHoleDiameter,
    obstacleMargin: input.obstacleMargin,
    effort: input.effort,
    layerCount: input.layerCount,
    allowBlindAndBuriedVias: input.allowBlindAndBuriedVias,
    minViaHoleEdgeToViaHoleEdgeClearance:
      input.minViaHoleEdgeToViaHoleEdgeClearance,
  })

  solver.solve()
  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)

  const violations = findForeignPadViaViolations(
    solver.solvedRoutes,
    input.obstacles,
    connMap,
    input.obstacleMargin,
  )
  expect(violations).toEqual([])

  const drc = evaluateIntraNodeBoardCopperDrc({
    node: input.nodeWithPortPoints,
    routes: solver.solvedRoutes.map((route) => ({
      ...route,
      traceThickness: input.traceWidth,
    })),
    obstacles: input.obstacles,
    connMap,
    layerCount: input.layerCount,
    traceThickness: input.traceWidth,
    viaDiameter: input.viaDiameter,
    traceClearance: 0.001,
    viaPadClearance: input.obstacleMargin,
    useCustomFixedClearances: true,
    materializeUnannotatedPads: true,
    checkSiblingViaClearance: false,
  })
  expect(drc.boardDrcIssueCount).toBe(0)
})

test("foreign copper clearance respects same-net pads and full-stack vs blind/buried via drill spans", () => {
  const connMap = new ConnectivityMap({
    net_a: ["conn_a", "pad_a"],
    net_b: ["conn_b", "pad_b"],
  })
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "cmn_test",
    center: { x: 0, y: 0 },
    width: 0.4,
    height: 0.4,
    availableZ: [0, 1, 2, 3],
    portPoints: [
      {
        x: -0.2,
        y: 0,
        z: 1,
        connectionName: "conn_a_mst0",
        rootConnectionName: "conn_a",
      },
      {
        x: 0.2,
        y: 0,
        z: 2,
        connectionName: "conn_a_mst0",
        rootConnectionName: "conn_a",
      },
    ],
  }
  const topForeignPad: Obstacle = {
    obstacleId: "pad_b",
    type: "rect",
    layers: ["top"],
    center: { x: 0.35, y: 0 },
    width: 0.3,
    height: 0.3,
    connectedTo: ["pad_b"],
  }
  const sameNetPad: Obstacle = {
    obstacleId: "pad_a",
    type: "rect",
    layers: ["inner1"],
    center: { x: 0.15, y: 0 },
    width: 0.3,
    height: 0.3,
    connectedTo: ["pad_a"],
  }
  const foreignByConnection = buildForeignObstaclesByConnection(node, {
    obstacles: [topForeignPad, sameNetPad],
    connMap,
    layerCount: 4,
    boardTraceThickness: 0.1,
    viaDiameter: 0.24,
    clearanceReach: 0.1,
  })
  expect(foreignByConnection.get("conn_a_mst0")?.length).toBe(1)

  const polyLines = [
    {
      connectionName: "conn_a_mst0",
      start: { x: -0.2, y: 0, z1: 1, z2: 1 },
      mPoints: [{ x: 0.25, y: 0, z1: 1, z2: 2 }],
      end: { x: 0.2, y: 0, z1: 2, z2: 2 },
    },
  ]
  const baseContext: ObstacleProjectionContext = {
    frame: { center: { x: 0, y: 0 }, coordinateScale: 1 },
    physicalBounds: { minX: -0.2, maxX: 0.2, minY: -0.2, maxY: 0.2 },
    layerCount: 4,
    allowBlindAndBuriedVias: false,
    viaDiameter: 0.24,
    boardTraceThickness: 0.1,
    boardTraceMargin: 0.1,
    viaPadClearance: 0.1,
    wireGapFloor: 0.003,
    bounds: { minX: -0.2, maxX: 0.2, minY: -0.2, maxY: 0.2 },
    clampWirePadding: 0,
    foreignByConnection,
  }

  expect(
    allPolyLinesClearForeignCopper(polyLines, {
      context: baseContext,
      spilledOnly: true,
    }),
  ).toBe(false)

  expect(
    allPolyLinesClearForeignCopper(polyLines, {
      context: { ...baseContext, allowBlindAndBuriedVias: true },
      spilledOnly: true,
    }),
  ).toBe(true)
})

test("MultiHeadPolyLineIntraNodeSolver3WithDrcValidation rejects non-finite minGaps during final acceptance", () => {
  const node: NodeWithPortPoints = {
    capacityMeshNodeId: "cmn_nan_guard",
    center: { x: 0, y: 0 },
    width: 0.4,
    height: 0.4,
    availableZ: [0, 1],
    portPoints: [
      { x: -0.2, y: 0, z: 0, connectionName: "net_a" },
      { x: 0.2, y: 0, z: 1, connectionName: "net_a" },
      { x: 0, y: -0.2, z: 0, connectionName: "net_b" },
      { x: 0, y: 0.2, z: 0, connectionName: "net_b" },
    ],
  }
  const solver = new MultiHeadPolyLineIntraNodeSolver3WithDrcValidation({
    nodeWithPortPoints: node,
    hyperParameters: {
      MULTI_HEAD_POLYLINE_SOLVER: true,
      SEGMENTS_PER_POLYLINE: 6,
      BOUNDARY_PADDING: -0.05,
      MINIMUM_FINAL_ACCEPTANCE_GAP: 0.001,
    },
    viaDiameter: 0.4,
    obstacles: [],
    layerCount: 2,
    boardTraceThickness: 0.15,
    boardTraceMargin: 0.1,
  })

  solver.lastCandidate = {
    polyLines: [
      {
        connectionName: "net_a",
        start: { x: -0.2, y: 0, z1: 0, z2: 0 },
        mPoints: [{ x: Number.NaN, y: 0, z1: 0, z2: 1 }],
        end: { x: 0.2, y: 0, z1: 1, z2: 1 },
      },
      {
        connectionName: "net_b",
        start: { x: 0, y: -0.2, z1: 0, z2: 0 },
        mPoints: [{ x: 0, y: 0, z1: 0, z2: 0 }],
        end: { x: 0, y: 0.2, z1: 0, z2: 0 },
      },
    ],
    g: 0,
    h: 0,
    f: 0,
    viaCount: 1,
    minGaps: [Number.NaN],
  }

  solver.tryFinalAcceptance()
  expect(solver.solved).toBe(false)
})

test(
  "Pipeline 9 routes srj16 sample 37 with zero via-to-pad or relaxed DRC errors",
  async () => {
    const { scenario } = await loadScenarioBySampleNumber("srj16", 37)
    const srj = toSimpleRouteJson(scenario)
    if (!srj) throw new Error("Expected srj16 sample 37 SimpleRouteJson")
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
      structuredClone(srj),
    )
    solver.solve()

    expect(solver.solved).toBe(true)
    expect(solver.failed).toBe(false)
    if (!solver.srjWithPointPairs) {
      throw new Error("Expected srjWithPointPairs after solve")
    }

    const drc = evaluateRelaxedDrc({
      inputSrj: srj,
      srjWithPointPairs: solver.srjWithPointPairs,
      routedTraces: solver.getOutputSimplifiedPcbTraces(),
    })
    expect(drc.errors).toEqual([])
  },
  { timeout: 120_000 },
)
