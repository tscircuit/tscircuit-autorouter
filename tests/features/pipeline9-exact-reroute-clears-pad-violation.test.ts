import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { Obstacle } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import { Pipeline9ExactRerouteSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9ExactRerouteSolver"

const pad: Obstacle = {
  type: "rect",
  layers: ["top"],
  center: { x: 2, y: 0.2 },
  width: 0.4,
  height: 0.4,
  connectedTo: ["other_net"],
}
const traceWidth = 0.1
const traceClearance = 0.1
/** The pad's preloaded trace, which the stage may not move. */
const padTrace: HighDensityRoute = {
  connectionName: "other_net",
  traceThickness: traceWidth,
  viaDiameter: 0.3,
  route: [
    { x: 2, y: 0.2, z: 0 },
    { x: 2, y: 2.5, z: 0 },
  ],
  vias: [],
}

/** Smallest gap in mm between the route's copper and the pad. */
function getPadGap(hdRoute: HighDensityRoute): number {
  let gap = Number.POSITIVE_INFINITY
  for (let pointIndex = 1; pointIndex < hdRoute.route.length; pointIndex++) {
    gap = Math.min(
      gap,
      getSegmentToObstacleDistance({
        start: hdRoute.route[pointIndex - 1]!,
        end: hdRoute.route[pointIndex]!,
        obstacle: pad,
      }) -
        traceWidth / 2,
    )
  }
  return gap
}

test("pipeline9 exact reroute replaces the part of a trace that runs too close to a pad", (): void => {
  // The straight trace passes 0.05mm under the pad.
  const route: HighDensityRoute = {
    connectionName: "signal",
    traceThickness: traceWidth,
    viaDiameter: 0.3,
    route: [
      { x: 0, y: -0.1, z: 0, pcb_port_id: "start_port" },
      { x: 4, y: -0.1, z: 0, pcb_port_id: "end_port" },
    ],
    vias: [],
  }
  const solver = new Pipeline9ExactRerouteSolver({
    hdRoutes: [route],
    isEnabled: true,
    fixedHdRoutes: [padTrace],
    obstacles: [pad],
    connMap: new ConnectivityMap({}),
    layerCount: 2,
    allowBlindAndBuriedVias: false,
    bounds: { minX: -1, maxX: 5, minY: -3, maxY: 3 },
    boardEdgeClearance: 0,
    traceClearance,
    viaToPadClearance: 0.1,
    sameNetViaSpacing: 0.25,
    getDrcErrorCenters: (hdRoutes) =>
      getPadGap(hdRoutes[0]!) < traceClearance ? [{ x: 2, y: -0.05 }] : [],
  })
  expect(getPadGap(route)).toBeLessThan(traceClearance)

  solver.solve()

  expect(solver.solved).toBe(true)
  const rerouted = solver.getOutput()[0]!
  expect(getPadGap(rerouted)).toBeGreaterThanOrEqual(traceClearance)
  expect(rerouted.route[0]).toEqual(route.route[0]!)
  expect(rerouted.route[rerouted.route.length - 1]).toEqual(route.route[1]!)
  expect(rerouted.vias).toEqual([])
})
