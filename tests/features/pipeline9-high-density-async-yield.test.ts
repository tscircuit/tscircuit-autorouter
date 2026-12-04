import { expect, test } from "bun:test"
import type { SolverRuntimeExecutor } from "@tscircuit/solver-utils"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline9HighDensitySolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensitySolver"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import type { NodeWithPortPoints } from "lib/types/high-density-types"

function createSyntheticNodes(count: number): NodeWithPortPoints[] {
  const nodes: NodeWithPortPoints[] = []
  for (let i = 0; i < count; i++) {
    const cx = i * 4
    nodes.push({
      capacityMeshNodeId: `node_${i}`,
      center: { x: cx, y: 0 },
      width: 2,
      height: 2,
      availableZ: [0, 1],
      portPoints: [
        { x: cx - 1, y: 0, z: 0, connectionName: `sig_${i}` },
        { x: cx + 1, y: 0, z: 0, connectionName: `sig_${i}` },
      ],
    })
  }
  return nodes
}

test("Pipeline9HighDensitySolver.solveAsync yields to event-loop timers while routing with preloaded fixed routes", async (): Promise<void> => {
  const fixedHdRoutes: PreloadedHighDensityRoute[] = [
    {
      connectionName: "preloaded_far_0",
      rootConnectionName: "preloaded_far_0",
      traceThickness: 0.15,
      viaDiameter: 0.3,
      route: [
        { x: 0, y: 50, z: 0 },
        { x: 10, y: 50, z: 0 },
      ],
      vias: [],
      preloadedTraceIndex: 0,
      preloadedRouteIndex: 0,
    },
  ]
  const solver = new Pipeline9HighDensitySolver({
    nodePortPoints: createSyntheticNodes(12),
    fixedHdRoutes,
    connMap: new ConnectivityMap({}),
    obstacles: [],
    layerCount: 2,
    viaDiameter: 0.3,
    traceWidth: 0.15,
    obstacleMargin: 0.15,
    effort: 1,
    captureSearchDebug: false,
  })

  const originalStep = solver.step.bind(solver)
  solver.step = (): void => {
    const busyUntil = performance.now() + 4
    while (performance.now() < busyUntil) {
      // Simulate synchronous step work so cooperative yielding must trigger.
    }
    originalStep()
  }

  let timerTicks = 0
  const timer = setInterval((): void => {
    timerTicks++
  }, 5)
  const runtime: SolverRuntimeExecutor = {
    executeAsync: async (): Promise<never> => {
      throw new Error(
        "Preloaded serial path should not dispatch worker batches",
      )
    },
  }
  try {
    await solver.solveAsync(runtime)
  } finally {
    clearInterval(timer)
  }

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)
  expect(solver.routes.length).toBe(12)
  expect(timerTicks).toBeGreaterThan(0)
})
