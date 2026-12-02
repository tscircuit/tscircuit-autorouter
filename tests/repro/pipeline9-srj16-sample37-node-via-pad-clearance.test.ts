import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib"
import { GrowShrinkHighDensityIntraNodeSolver } from "lib/solvers/HyperHighDensitySolver/GrowShrinkHighDensityIntraNodeSolver/GrowShrinkHighDensityIntraNodeSolver"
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

type CapturedSrj16NodeFixture = {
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
  allowBlindAndBuriedVias?: boolean
  minViaHoleEdgeToViaHoleEdgeClearance: number
}

const loadSrj16Sample37NodeFixture = (): CapturedSrj16NodeFixture => {
  const compressed = readFileSync(
    new URL(
      "../fixtures/assets/srj16-sample37-hd-node-via-pad.json.gz",
      import.meta.url,
    ),
  )
  const jsonText = gunzipSync(new Uint8Array(compressed)).toString("utf8")
  return JSON.parse(jsonText) as CapturedSrj16NodeFixture
}

const getViaRectPadCopperGap = (
  via: { x: number; y: number; viaDiameter: number },
  pad: Obstacle,
): number => {
  const halfWidth = pad.width / 2
  const halfHeight = pad.height / 2
  const dx = Math.max(
    pad.center.x - halfWidth - via.x,
    0,
    via.x - (pad.center.x + halfWidth),
  )
  const dy = Math.max(
    pad.center.y - halfHeight - via.y,
    0,
    via.y - (pad.center.y + halfHeight),
  )
  return Math.hypot(dx, dy) - via.viaDiameter / 2
}

const collectForeignViaViolations = (
  routes: ReadonlyArray<HighDensityIntraNodeRoute>,
  boardSpec: {
    obstacles: ReadonlyArray<Obstacle>
    connMap: ConnectivityMap
    requiredClearance: number
  },
) =>
  routes.flatMap((route) =>
    route.vias.flatMap((via) =>
      boardSpec.obstacles
        .filter(
          (obstacle) =>
            !isObstacleConnectedToRoute(obstacle, route, boardSpec.connMap),
        )
        .map((obstacle) => ({
          connectionName: route.connectionName,
          obstacleId: obstacle.obstacleId,
          gap: getViaRectPadCopperGap(
            { x: via.x, y: via.y, viaDiameter: route.viaDiameter },
            obstacle,
          ),
        }))
        .filter((item) => item.gap < boardSpec.requiredClearance - 1e-6),
    ),
  )

test("srj16 sample 37 node solver clears foreign BGA pads", (): void => {
  const fixture = loadSrj16Sample37NodeFixture()
  const connMap = new ConnectivityMap(fixture.connMapNetMap)
  const solver = new GrowShrinkHighDensityIntraNodeSolver({
    nodeWithPortPoints: fixture.nodeWithPortPoints,
    obstacles: fixture.obstacles,
    colorMap: fixture.colorMap,
    connMap,
    fixedHdRoutes: [],
    preservePhysicalGeometry: false,
    traceWidth: fixture.traceWidth,
    viaDiameter: fixture.viaDiameter,
    viaHoleDiameter: fixture.viaHoleDiameter,
    obstacleMargin: fixture.obstacleMargin,
    effort: fixture.effort,
    layerCount: fixture.layerCount,
    allowBlindAndBuriedVias: fixture.allowBlindAndBuriedVias ?? false,
    minViaHoleEdgeToViaHoleEdgeClearance:
      fixture.minViaHoleEdgeToViaHoleEdgeClearance,
  })
  solver.solve()

  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)
  expect(
    collectForeignViaViolations(solver.solvedRoutes, {
      obstacles: fixture.obstacles,
      connMap,
      requiredClearance: fixture.obstacleMargin,
    }),
  ).toEqual([])
})

test(
  "Pipeline 9 routes srj16 sample 37 without via-to-pad or relaxed DRC errors",
  async (): Promise<void> => {
    const { scenario } = await loadScenarioBySampleNumber("srj16", 37)
    const srj = toSimpleRouteJson(scenario)
    if (!srj) throw new Error("Expected srj16 sample 37 SimpleRouteJson")
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
      structuredClone(srj),
    )
    solver.solve()

    expect(solver.failed, solver.error ?? "").toBe(false)
    expect(solver.solved).toBe(true)
    const drc = evaluateRelaxedDrc({
      inputSrj: srj,
      srjWithPointPairs: solver.srjWithPointPairs!,
      routedTraces: solver.getOutputSimplifiedPcbTraces(),
    })
    expect(drc.errors).toEqual([])
  },
  { timeout: 120_000 },
)
