import { expect, test } from "bun:test"
import "bun-match-svg"
import { getSvgFromGraphicsObject } from "graphics-debug"
import { SingleHighDensityRouteStitchSolver3 } from "lib/solvers/RouteStitchingSolver/SingleHighDensityRouteStitchSolver3"
import type { HighDensityIntraNodeRoute } from "lib/types/high-density-types"

type RoutePoint = HighDensityIntraNodeRoute["route"][number]

function fragment(route: RoutePoint[]): HighDensityIntraNodeRoute {
  return {
    connectionName: "clock_section",
    traceThickness: 0.127,
    viaDiameter: 0.327,
    route,
    vias: [],
  }
}

test("a nearby inner-layer stub cannot replace a preloaded bottom-layer endpoint", async (): Promise<void> => {
  const solver = new SingleHighDensityRouteStitchSolver3({
    connectionName: "clock_section",
    start: { x: 10, y: 0, z: 7 },
    end: { x: 0, y: 0, z: 2 },
    isStitchSegmentClear: () => true,
    stitchClearanceMode: "require_clear",
    hdRoutes: [
      fragment([
        { x: 0.05, y: 0, z: 2 },
        { x: 9.98, y: 0, z: 2 },
      ]),
      fragment([
        { x: 9.98, y: 0, z: 2 },
        { x: 9.98, y: 0, z: 7 },
      ]),
      fragment([
        { x: 9.98, y: 0, z: 2 },
        { x: 10, y: 0, z: 2 },
      ]),
    ],
  })
  solver.solve()

  expect(solver.error).toBeNull()
  const route = solver.mergedHdRoute.route
  // Side view: board X in mm, vertical position is the negative layer index.
  // This is a layer diagram, not a physical stackup drawing.
  await expect(
    getSvgFromGraphicsObject(
      {
        coordinateSystem: "cartesian",
        lines: [
          {
            points: route.map((point) => ({ x: point.x, y: -point.z })),
            strokeColor: "#2563eb",
            strokeWidth: solver.mergedHdRoute.traceThickness,
          },
        ],
        circles: [
          {
            center: { x: 10, y: -7 },
            radius: 0.3,
            stroke: "#111827",
            fill: "#fbbf24",
          },
          {
            center: { x: 0, y: -2 },
            radius: 0.3,
            stroke: "#111827",
            fill: "#fbbf24",
          },
          ...[route[0]!, route.at(-1)!].map((point) => ({
            center: { x: point.x, y: -point.z },
            radius: 0.15,
            fill: "#2563eb",
          })),
        ],
        texts: [
          {
            x: 0,
            y: 0,
            text: "Stitched route must end on both declared layers",
            fontSize: 0.35,
            anchorSide: "center_left",
          },
          {
            x: 0,
            y: -0.6,
            text: `Blue endpoints: layer ${route[0]!.z} and layer ${route.at(-1)!.z}`,
            fontSize: 0.3,
            anchorSide: "center_left",
          },
          {
            x: 0,
            y: -1.1,
            text: "Blue output endpoints must land on both orange terminal circles.",
            fontSize: 0.22,
            anchorSide: "center_left",
          },
          {
            x: 0,
            y: -2.6,
            text: "Required: inner2 (layer 2)",
            fontSize: 0.3,
            anchorSide: "center_left",
          },
          {
            x: 5.5,
            y: -7.6,
            text: "Required: bottom (layer 7)",
            fontSize: 0.3,
            anchorSide: "center_left",
          },
        ],
      },
      { backgroundColor: "white", svgWidth: 1000, svgHeight: 650 },
    ),
  ).toMatchSvgSnapshot(import.meta.path)
  expect([route[0], route.at(-1)]).toContainEqual({ x: 0, y: 0, z: 2 })
  expect([route[0], route.at(-1)]).toContainEqual({ x: 10, y: 0, z: 7 })
})
