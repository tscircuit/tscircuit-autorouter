import { describe, expect, test } from "bun:test"
import { calculatePerpendicularPointsAtDistance } from "lib/utils/calculatePointsAtDistance"
import { classifyPointInBounds } from "lib/utils/classifyPointInBounds"
import { cloneAndShuffleArray } from "lib/utils/cloneAndShuffleArray"
import { getSegmentCapsuleInterval } from "lib/utils/getSegmentCapsuleInterval"
import { getViaDimensions } from "lib/utils/getViaDimensions"

describe("cloneAndShuffleArray", () => {
  test("returns a shallow clone when seed is 0 or array is empty and handles negative/fractional seeds", () => {
    const original = [1, 2, 3]
    const zeroSeedResult = cloneAndShuffleArray(original, 0)
    expect(zeroSeedResult).toEqual([1, 2, 3])
    expect(zeroSeedResult).not.toBe(original)

    const empty: number[] = []
    expect(cloneAndShuffleArray(empty, 1)).not.toBe(empty)

    expect(cloneAndShuffleArray([1, 2, 3], -1).sort()).toEqual([1, 2, 3])
    expect(cloneAndShuffleArray([1, 2, 3, 4], 1.7).sort()).toEqual([1, 2, 3, 4])
  })
})

describe("calculatePerpendicularPointsAtDistance", () => {
  test("returns finite points at distance k when externalPoint and centerPoint coincide", () => {
    const { A, B } = calculatePerpendicularPointsAtDistance(
      { x: 5, y: 5 },
      { x: 5, y: 5 },
      4,
    )
    expect(Number.isFinite(A.x)).toBe(true)
    expect(Number.isFinite(A.y)).toBe(true)
    expect(Number.isFinite(B.x)).toBe(true)
    expect(Number.isFinite(B.y)).toBe(true)
    expect(Math.hypot(A.x - B.x, A.y - B.y)).toBeCloseTo(4, 10)
  })
})

describe("classifyPointInBounds", () => {
  test("returns outside for NaN/negative epsilon and inverted bounds", () => {
    const bounds = { minX: 0, maxX: 10, minY: 0, maxY: 10 }
    expect(
      classifyPointInBounds({
        point: { x: 999, y: 999 },
        bounds,
        epsilon: Number.NaN,
      }),
    ).toBe("outside")
    expect(
      classifyPointInBounds({
        point: { x: 5, y: 5 },
        bounds,
        epsilon: -1,
      }),
    ).toBe("outside")
    expect(
      classifyPointInBounds({
        point: { x: 10, y: 5 },
        bounds: { minX: 10, maxX: 10 - 1e-7, minY: 0, maxY: 10 },
      }),
    ).toBe("outside")
  })
})

describe("getSegmentCapsuleInterval", () => {
  test("returns undefined for negative, zero, or non-finite radius", () => {
    expect(
      getSegmentCapsuleInterval({
        start: { x: -2, y: 0 },
        end: { x: 2, y: 0 },
        capsuleStart: { x: 0, y: 0 },
        capsuleEnd: { x: 0, y: 0 },
        radius: -5,
      }),
    ).toBeUndefined()
    expect(
      getSegmentCapsuleInterval({
        start: { x: -2, y: 0 },
        end: { x: 2, y: 0 },
        capsuleStart: { x: 0, y: 0 },
        capsuleEnd: { x: 0, y: 0 },
        radius: Number.NaN,
      }),
    ).toBeUndefined()
  })
})

describe("getViaDimensions", () => {
  test("falls back to default 0.3 pad diameter when legacy minViaDiameter is NaN", () => {
    const dims = getViaDimensions({ minViaDiameter: Number.NaN })
    expect(dims).toEqual({ padDiameter: 0.3, holeDiameter: 0.15 })
  })
})
