import { expect, test } from "bun:test"
import { segmentToBoundsMinDistance } from "@tscircuit/math-utils"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline9EffortCleanupSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9EffortCleanupSolver"
import type { SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"

test("cleanup removes a layer excursion through staggered obstacles only after validation", (): void => {
  const signal: HighDensityRoute = {
    connectionName: "signal",
    traceThickness: 0.15,
    viaDiameter: 0.4,
    route: [
      { x: 1, y: 3, z: 0, pcb_port_id: "a" },
      { x: 2, y: 3, z: 0 },
      { x: 2, y: 3, z: 1 },
      { x: 5, y: 3, z: 1 },
      { x: 5, y: 3, z: 0 },
      { x: 6, y: 3, z: 0, pcb_port_id: "b" },
    ],
    vias: [
      { x: 2, y: 3 },
      { x: 5, y: 3 },
    ],
  }
  const clearance = 0.1
  const srj: SimpleRouteJson = {
    bounds: { minX: 0, minY: 0, maxX: 7, maxY: 6 },
    layerCount: 2,
    connections: [],
    minTraceWidth: signal.traceThickness,
    minViaDiameter: signal.viaDiameter,
    minTraceToPadEdgeClearance: clearance,
    minBoardEdgeClearance: 0.2,
    obstacles: [
      { x: 3, y: 1.9 },
      { x: 4, y: 4.1 },
    ].map((center, index) => ({
      type: "rect",
      center,
      width: 0.5,
      height: 2.9,
      layers: ["top"],
      zLayers: [0],
      connectedTo: [`pad${index}`],
    })),
  }
  const original = structuredClone(signal)
  for (const targetViaCount of [2, 0]) {
    const solver = new Pipeline9EffortCleanupSolver({
      effort: 1,
      viaRemovalPasses: 2,
      config: {
        hdRoutes: [signal],
        obstacles: srj.obstacles,
        connMap: new ConnectivityMap({}),
        colorMap: {},
        defaultViaDiameter: signal.viaDiameter,
        layerCount: srj.layerCount,
        minTraceToPadEdgeClearance: clearance,
        enableCrossingViaReduction: true,
        preserveRouteEndpoints: true,
      },
      planarViaCleanup: { srj, targetViaCount, viaHoleDiameter: 0.2 },
      getCost: ([trace]) => ({
        vias: trace!.vias.length,
        points: trace!.route.length,
      }),
      isValid: ([trace]) =>
        trace!.route.every((point, i, points) => {
          const next = points[i + 1]
          if (!next || point.z !== 0 || next.z !== 0) return true
          return srj.obstacles.every(
            ({ center, width, height }) =>
              segmentToBoundsMinDistance(point, next, {
                minX: center.x - width / 2,
                maxX: center.x + width / 2,
                minY: center.y - height / 2,
                maxY: center.y + height / 2,
              }) >=
              clearance + signal.traceThickness / 2,
          )
        }),
    })
    solver.solve()
    const result = solver.getOutput()[0]!
    expect(result.vias).toHaveLength(targetViaCount)
    expect(result.route[0]).toEqual(signal.route[0])
    expect(result.route.at(-1)).toEqual(signal.route.at(-1))
    expect(signal).toEqual(original)
    if (targetViaCount === 0) {
      expect(solver.planarViaRemoval!.iterations).toBeGreaterThan(1)
      expect(result.route.every((point) => point.z === 0)).toBeTrue()
      expect(solver.params.isValid([result])).toBeTrue()
    } else {
      expect(solver.planarViaRemoval).toBeUndefined()
    }
  }
})
