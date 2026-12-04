import { expect, test } from "bun:test"
import { doesSegmentCrossPolygonBoundary } from "lib/utils/polygonContainment"

test("doesSegmentCrossPolygonBoundary detects chords crossing outside concave L-shaped and U-shaped polygons", () => {
  // L-shaped board with missing top-right quadrant [5..10] x [5..10]
  const lShape = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 5 },
    { x: 5, y: 5 },
    { x: 5, y: 10 },
    { x: 0, y: 10 },
  ]

  // Segment connecting the two inner notch edges cuts directly across the exterior cutout
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: 5, y: 8 },
      end: { x: 8, y: 5 },
      polygon: lShape,
      margin: 0.2,
    }),
  ).toBe(true)

  // Segment staying cleanly inside the lower arm of the L-shape is allowed
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: 2, y: 2 },
      end: { x: 8, y: 2 },
      polygon: lShape,
      margin: 0.2,
    }),
  ).toBe(false)

  // U-shaped board with a top notch [3..7] x [5..10]
  const uShape = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 7, y: 10 },
    { x: 7, y: 5 },
    { x: 3, y: 5 },
    { x: 3, y: 10 },
    { x: 0, y: 10 },
  ]

  // Collinear segment along y = 10 bridging across the open top notch is outside the board
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: 2, y: 10 },
      end: { x: 8, y: 10 },
      polygon: uShape,
      margin: 0.2,
    }),
  ).toBe(true)

  // Segment cutting diagonally across the open notch from (3, 8) to (7, 8) is outside the board
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: 3, y: 8 },
      end: { x: 7, y: 8 },
      polygon: uShape,
      margin: 0.2,
    }),
  ).toBe(true)
})
