import { expect, test } from "bun:test"
import type { Obstacle } from "lib/types"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import {
  routePipeline9ExactPath,
  type Pipeline9ExactPathProblem,
} from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/routePipeline9ExactPath"

const createBall = (x: number, y: number): Obstacle => ({
  type: "rect",
  shape: "circle",
  layers: ["top"],
  center: { x, y },
  width: 0.35,
  height: 0.35,
  connectedTo: [`ball_${x}_${y}`],
})

test("pipeline9 exact path threads a ball gap that leaves 0.02mm of slack", (): void => {
  // 0.65mm pitch, 0.35mm balls: a 0.08mm trace with 0.1mm clearance fits the
  // 0.3mm gap only within 0.01mm of its centre line, off any regular grid.
  const balls = [createBall(0.137, 0.213), createBall(0.787, 0.213)]
  const problem: Pipeline9ExactPathProblem = {
    start: { x: 0.31, y: -0.9, z: 0 },
    end: { x: 0.62, y: 1.1, z: 0 },
    bounds: { minX: -0.4, maxX: 1.3, minY: -1, maxY: 1.2 },
    layerCount: 1,
    zLayers: [0],
    traceWidth: 0.08,
    viaDiameter: 0.35,
    traceClearance: 0.1,
    viaToPadClearance: 0.1,
    sameNetViaSpacing: 0.25,
    wires: [
      // Close the way around the balls on both sides.
      {
        start: { x: -0.4, y: 0.213 },
        end: { x: 0.137, y: 0.213 },
        z: 0,
        width: 0.08,
      },
      {
        start: { x: 0.787, y: 0.213 },
        end: { x: 1.3, y: 0.213 },
        z: 0,
        width: 0.08,
      },
    ],
    vias: [],
    pads: balls.map((obstacle) => ({
      obstacle,
      zLayers: [0],
      isSameNet: false,
    })),
  }

  const path = routePipeline9ExactPath(problem)

  expect(path).toBeDefined()
  expect(path![0]).toEqual(problem.start)
  expect(path![path!.length - 1]).toEqual(problem.end)
  for (let pointIndex = 1; pointIndex < path!.length; pointIndex++) {
    for (const obstacle of balls) {
      const gap =
        getSegmentToObstacleDistance({
          start: path![pointIndex - 1]!,
          end: path![pointIndex]!,
          obstacle,
        }) -
        problem.traceWidth / 2
      expect(gap).toBeGreaterThanOrEqual(problem.traceClearance)
    }
  }
})
