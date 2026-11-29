import { expect, test } from "bun:test"
import { findCircleLineIntersections } from "lib/solvers/HighDensitySolver/TwoRouteHighDensitySolver/findCircleLineIntersections"

test("findCircleLineIntersections handles short horizontal segments and near-tangent PCB secants", (): void => {
  const shortCircle = { x: 0, y: 0.2, r: 0.25 }
  const shortHorizontal = {
    p1: { x: 0.1496, y: 0 },
    p2: { x: 0.1504, y: 0 },
  }

  const shortIntersections = findCircleLineIntersections(
    shortCircle,
    shortHorizontal,
  )
  expect(shortIntersections).toHaveLength(1)
  expect(shortIntersections[0]?.x).toBeCloseTo(0.15, 8)
  expect(shortIntersections[0]?.y).toBeCloseTo(0, 8)

  const secantCircle = { x: 0, y: 0, r: 0.45 }
  const verticalPoints = findCircleLineIntersections(secantCircle, {
    p1: { x: 0.4495, y: -1 },
    p2: { x: 0.4495, y: 1 },
  })
  expect(verticalPoints).toHaveLength(2)
  for (const point of verticalPoints) {
    expect(
      Math.hypot(point.x - secantCircle.x, point.y - secantCircle.y),
    ).toBeCloseTo(secantCircle.r, 8)
  }

  const horizontalPoints = findCircleLineIntersections(secantCircle, {
    p1: { x: -1, y: 0.4495 },
    p2: { x: 1, y: 0.4495 },
  })
  expect(horizontalPoints).toHaveLength(2)
  for (const point of horizontalPoints) {
    expect(
      Math.hypot(point.x - secantCircle.x, point.y - secantCircle.y),
    ).toBeCloseTo(secantCircle.r, 8)
  }

  const tangentPoints = findCircleLineIntersections(secantCircle, {
    p1: { x: -1, y: 0.45 },
    p2: { x: 1, y: 0.45 },
  })
  expect(tangentPoints).toHaveLength(1)
  expect(tangentPoints[0]?.x).toBeCloseTo(0, 8)
  expect(tangentPoints[0]?.y).toBeCloseTo(0.45, 8)
})

