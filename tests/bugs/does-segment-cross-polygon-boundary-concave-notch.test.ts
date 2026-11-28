import { expect, test } from "bun:test"
import {
  doesSegmentCrossPolygonBoundary,
  type PolygonPoint,
} from "lib/utils/polygonContainment"

test("doesSegmentCrossPolygonBoundary rejects segments bridging across a concave board notch", () => {
  const uShapedOutline: PolygonPoint[] = [
    { x: -8, y: -6 },
    { x: -2, y: -6 },
    { x: -2, y: 2 },
    { x: 2, y: 2 },
    { x: 2, y: -6 },
    { x: 8, y: -6 },
    { x: 8, y: 6 },
    { x: -8, y: 6 },
  ]

  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: -2, y: -4 },
      end: { x: 2, y: -4 },
      polygon: uShapedOutline,
    }),
  ).toBe(true)
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: -2, y: 2 },
      end: { x: 2, y: -4 },
      polygon: uShapedOutline,
      margin: 0,
    }),
  ).toBe(true)
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: -7, y: -6 },
      end: { x: -3, y: -6 },
      polygon: uShapedOutline,
    }),
  ).toBe(false)
  expect(
    doesSegmentCrossPolygonBoundary({
      start: { x: -5, y: -4 },
      end: { x: -5, y: 4 },
      polygon: uShapedOutline,
    }),
  ).toBe(false)
})
