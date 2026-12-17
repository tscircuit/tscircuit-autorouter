import { expect, test } from "bun:test"
import {
  getSvgFromGraphicsObject,
  type GraphicsObject,
  type Point,
} from "graphics-debug"
import { SingleHighDensityRouteStitchSolver3 } from "lib/solvers/RouteStitchingSolver/SingleHighDensityRouteStitchSolver3"
import fixture from "./fixtures/stm32-preloaded-section.json"

type StitchCapture = Omit<
  ConstructorParameters<typeof SingleHighDensityRouteStitchSolver3>[0],
  "isStitchSegmentClear" | "stitchClearanceMode"
> & {
  pads: Array<{ center: Point; width: number; height: number }>
  fanouts: Point[][]
}

const { pads, fanouts, ...capture }: StitchCapture = fixture

function visualizeStitchedSection(
  solver: SingleHighDensityRouteStitchSolver3,
): GraphicsObject {
  const { route, traceThickness } = solver.mergedHdRoute
  const first = route[0]!
  const capturedStart = solver.start
  const aligned = first.z === capturedStart.z
  const startColor = aligned ? "#2563eb" : "#c2410c"
  // Both panels run along the same board Y axis. The lower panel separates the
  // copper layers at equal intervals so coincident XY points remain visible.
  const xy = (point: Point): Point => ({
    x: point.y - capturedStart.y,
    y: point.x - capturedStart.x + 2.5,
  })
  const layerView = (point: { y: number; z: number }): Point => ({
    x: point.y - capturedStart.y,
    y: (2 - point.z) * 0.65,
  })
  const layers = ["inner2", "inner3", "inner4", "inner5", "inner6", "bottom"]
  return {
    coordinateSystem: "cartesian",
    rects: pads.map((pad) => ({
      center: xy(pad.center),
      width: pad.height,
      height: pad.width,
      fill: "#e2e8f0",
      stroke: "#94a3b8",
    })),
    lines: [
      ...fanouts.map((fanout) => ({
        points: fanout.map(xy),
        strokeColor: "#b45309",
        strokeWidth: traceThickness,
      })),
      {
        points: route.map(xy),
        strokeColor: "#2563eb",
        strokeWidth: traceThickness,
      },
      ...layers.map((_, index) => ({
        points: [
          { x: -0.65, y: -index * 0.65 },
          { x: 12.65, y: -index * 0.65 },
        ],
        strokeColor: "#cbd5e1",
        strokeWidth: 0.018,
      })),
      {
        points: route.map(layerView),
        strokeColor: "#2563eb",
        strokeWidth: traceThickness,
      },
    ],
    circles: [
      {
        center: layerView(capturedStart),
        radius: 0.22,
        stroke: "#b45309",
        fill: "#fef3c7",
      },
      { center: layerView(first), radius: 0.105, fill: startColor },
      { center: layerView(solver.end), radius: 0.105, fill: "#2563eb" },
    ],
    texts: [
      {
        x: -1.65,
        y: 4.9,
        text: "STM32MP157 · preloaded DDR section",
        fontSize: 0.42,
        anchorSide: "center_left",
      },
      {
        x: -1.65,
        y: 4.25,
        text: "Board crop · retained pad fanouts in amber, stitched route in blue",
        fontSize: 0.28,
        anchorSide: "center_left",
      },
      {
        x: -1.65,
        y: 0.8,
        text: "Layer view · dot shows the route start, amber circle shows the required start",
        fontSize: 0.28,
        anchorSide: "center_left",
      },
      ...layers.map((text, index) => ({
        x: -1.65,
        y: -index * 0.65,
        text,
        fontSize: 0.25,
        anchorSide: "center_left" as const,
      })),
      {
        x: -1.65,
        y: -4.05,
        text: aligned
          ? "The stitched start lands on the bottom-layer fanout."
          : "The route starts on inner2. Endpoint matching rejects the replacement.",
        fontSize: 0.29,
        color: startColor,
        anchorSide: "center_left",
      },
    ],
  }
}

// Captured at the stitching stage of the real STM32MP157 benchmark, after
// local routing split the preloaded section into 25 fragments.
test("stitches the STM32 preloaded DDR section to both declared terminal layers", async (): Promise<void> => {
  const solver = new SingleHighDensityRouteStitchSolver3({
    ...capture,
    isStitchSegmentClear: () => true,
    stitchClearanceMode: "prefer_clear",
  })
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.error).toBeNull()
  const route = solver.mergedHdRoute.route
  expect(route[0]).toEqual({ x: capture.end.x, y: capture.end.y, z: 7 })
  expect(route.at(-1)).toEqual({ x: capture.start.x, y: capture.start.y, z: 2 })
  await expect(
    getSvgFromGraphicsObject(visualizeStitchedSection(solver), {
      backgroundColor: "white",
      svgWidth: 1200,
      svgHeight: 850,
    }),
  ).toMatchSvgSnapshot(import.meta.path)
})
