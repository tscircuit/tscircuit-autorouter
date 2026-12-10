import { expect, test } from "bun:test"
import { segmentToSegmentMinDistance } from "@tscircuit/math-utils"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { Obstacle } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import { Pipeline9ExactRerouteSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9ExactRerouteSolver"

const traceWidth = 0.1
const traceClearance = 0.1

/** A wall along x=0 with three openings: 0.2mm, 0.32mm and 0.32mm high. */
const wall: Obstacle[] = [
  [-1, -0.1],
  [0.1, 0.34],
  [0.66, 0.84],
  [1.16, 2],
].map(([minY, maxY], index) => ({
  type: "rect",
  layers: ["top"],
  center: { x: 0, y: (minY! + maxY!) / 2 },
  width: 0.4,
  height: maxY! - minY!,
  connectedTo: [`wall_${index}`],
}))

/** The lowest wall pad's preloaded trace, which the stage may not move. */
const wallTrace: HighDensityRoute = {
  connectionName: "wall_0",
  traceThickness: traceWidth,
  viaDiameter: 0.3,
  route: [
    { x: 0, y: -0.55, z: 0 },
    { x: 0, y: -0.9, z: 0 },
  ],
  vias: [],
}

/** Midpoints of route segments that run too close to the wall or each other. */
const getErrorCenters = (
  hdRoutes: HighDensityRoute[],
): { x: number; y: number }[] => {
  const centers: { x: number; y: number }[] = []
  for (const [routeIndex, route] of hdRoutes.entries()) {
    for (const [pointIndex, end] of route.route.slice(1).entries()) {
      const start = route.route[pointIndex]!
      const padGap = Math.min(
        ...wall.map(
          (obstacle) =>
            getSegmentToObstacleDistance({ start, end, obstacle }) -
            traceWidth / 2,
        ),
      )
      const traceGap = Math.min(
        ...hdRoutes
          .slice(routeIndex + 1)
          .flatMap((other) =>
            other.route
              .slice(1)
              .map((end, index) => ({ start: other.route[index]!, end })),
          )
          .map(
            (other) =>
              segmentToSegmentMinDistance(start, end, other.start, other.end) -
              traceWidth,
          ),
        Number.POSITIVE_INFINITY,
      )
      if (Math.min(padGap, traceGap) < traceClearance) {
        centers.push({ x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 })
      }
    }
  }
  return centers
}

test("pipeline9 exact reroute moves the route that holds the only opening another route fits through", (): void => {
  // The lower route runs through the 0.2mm opening, which is too small. The
  // only other opening it can reach is taken by the upper route, which can
  // move to the third opening.
  const lowerRoute: HighDensityRoute = {
    connectionName: "lower",
    traceThickness: traceWidth,
    viaDiameter: 0.3,
    route: [
      { x: -1.5, y: 0, z: 0, pcb_port_id: "lower_start" },
      { x: 1.5, y: 0, z: 0, pcb_port_id: "lower_end" },
    ],
    vias: [],
  }
  const upperRoute: HighDensityRoute = {
    connectionName: "upper",
    traceThickness: traceWidth,
    viaDiameter: 0.3,
    route: [
      { x: -1.5, y: 0.75, z: 0, pcb_port_id: "upper_start" },
      { x: -0.5, y: 0.5, z: 0 },
      { x: 0.5, y: 0.5, z: 0 },
      { x: 1.5, y: 0.75, z: 0, pcb_port_id: "upper_end" },
    ],
    vias: [],
  }
  const hdRoutes = [lowerRoute, upperRoute]
  expect(getErrorCenters(hdRoutes)).toEqual([{ x: 0, y: 0 }])

  const solver = new Pipeline9ExactRerouteSolver({
    hdRoutes,
    isEnabled: true,
    fixedHdRoutes: [wallTrace],
    obstacles: wall,
    connMap: new ConnectivityMap({}),
    layerCount: 1,
    allowBlindAndBuriedVias: false,
    // The board ends just beside the route ends, so no route can pass them.
    bounds: { minX: -1.6, maxX: 1.6, minY: -1, maxY: 2 },
    boardEdgeClearance: 0,
    traceClearance,
    viaToPadClearance: 0.1,
    sameNetViaSpacing: 0.25,
    getDrcErrorCenters: getErrorCenters,
  })
  solver.solve()

  expect(solver.solved).toBe(true)
  const [lower, upper] = solver.getOutput()
  expect(getErrorCenters([lower!, upper!])).toEqual([])
  for (const [route, original] of [
    [lower!, lowerRoute],
    [upper!, upperRoute],
  ] as const) {
    expect(route.route[0]).toEqual(original.route[0]!)
    expect(route.route[route.route.length - 1]).toEqual(
      original.route[original.route.length - 1]!,
    )
  }
  // The upper route now crosses the wall through the third opening.
  const crossesThirdOpening = upper!.route.slice(1).some((end, index) => {
    const start = upper!.route[index]!
    return (
      Math.min(start.x, end.x) <= 0 &&
      Math.max(start.x, end.x) >= 0 &&
      Math.min(start.y, end.y) > 0.84
    )
  })
  expect(crossesThirdOpening).toBe(true)
})
