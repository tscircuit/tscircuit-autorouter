import { expect, test } from "bun:test"
import {
  routePipeline9ExactPath,
  type Pipeline9ExactPathProblem,
} from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/routePipeline9ExactPath"

test("pipeline9 exact path changes layer only where a through via clears copper on every layer", (): void => {
  // The start layer is walled off, so the path must change layer. A wire on
  // the third layer runs under the direct line and keeps the via off it.
  const problem: Pipeline9ExactPathProblem = {
    start: { x: 0, y: 0, z: 0 },
    end: { x: 2, y: 0, z: 1 },
    bounds: { minX: -0.5, maxX: 2.5, minY: -1, maxY: 1 },
    layerCount: 3,
    zLayers: [0, 1],
    traceWidth: 0.1,
    viaDiameter: 0.3,
    traceClearance: 0.1,
    viaToPadClearance: 0.1,
    sameNetViaSpacing: 0.25,
    wires: [
      { start: { x: 1, y: -1 }, end: { x: 1, y: 1 }, z: 0, width: 0.1 },
      { start: { x: -0.5, y: 0 }, end: { x: 0.8, y: 0 }, z: 2, width: 0.1 },
    ],
    vias: [],
    pads: [],
  }

  const path = routePipeline9ExactPath(problem)

  expect(path).toBeDefined()
  const viaPoints = path!.filter(
    (point, pointIndex) =>
      pointIndex > 0 && point.z !== path![pointIndex - 1]!.z,
  )
  expect(viaPoints).toHaveLength(1)
  const via = viaPoints[0]!
  // Left of the wall on the start layer.
  expect(via.x).toBeLessThanOrEqual(1 - 0.05 - 0.1 - 0.15)
  // Clear of the wire on the third layer, which the via also passes through.
  const distanceToLowerWire =
    via.x <= 0.8 ? Math.abs(via.y) : Math.hypot(via.x - 0.8, via.y)
  expect(distanceToLowerWire - 0.05 - 0.15).toBeGreaterThanOrEqual(0.1)
})
