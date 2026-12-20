import { describe, expect, test } from "bun:test"
import { NativeObstacleTree } from "lib/data-structures/ObstacleTree"
import { TargetTree } from "lib/data-structures/TargetTree"
import type { Obstacle } from "lib/types"
import { getPointKey } from "lib/utils/getPointKey"
import { limitVisualizations } from "lib/utils/limitVisualizations"

describe("NativeObstacleTree", () => {
  test("indexes and queries all buckets crossed by obstacles and search boxes spanning a cell boundary", () => {
    const boundaryObstacle: Obstacle = {
      type: "rect",
      layers: ["top"],
      center: { x: 0.4, y: 0.2 },
      width: 0.2,
      height: 0.2,
      connectedTo: [],
    }
    const tree = new NativeObstacleTree([boundaryObstacle])

    // Query entirely inside the upper bucket [0.4, 0.8) overlapping [0.3, 0.5]
    const upperBucketHit = tree.getNodesInArea(0.45, 0.2, 0.05, 0.05)
    expect(upperBucketHit).toEqual([boundaryObstacle])

    // Query spanning the boundary [0.3, 0.5] targeting an obstacle entirely in bucket 1
    const upperOnlyObstacle: Obstacle = {
      type: "rect",
      layers: ["top"],
      center: { x: 0.48, y: 0.2 },
      width: 0.04,
      height: 0.04,
      connectedTo: [],
    }
    const tree2 = new NativeObstacleTree([upperOnlyObstacle])
    const spanningQueryHit = tree2.getNodesInArea(0.4, 0.2, 0.2, 0.2)
    expect(spanningQueryHit).toEqual([upperOnlyObstacle])
  })
})

describe("TargetTree", () => {
  test("safely ignores non-finite bounds and non-finite search areas without hanging", () => {
    const validTarget = {
      x: 1,
      y: 1,
      bounds: { minX: 0, minY: 0, maxX: 2, maxY: 2 },
      connectionName: "net1",
      availableZ: [0],
    }
    const infiniteTarget = {
      x: 0,
      y: 0,
      bounds: {
        minX: Number.NEGATIVE_INFINITY,
        minY: 0,
        maxX: Number.POSITIVE_INFINITY,
        maxY: 2,
      },
      connectionName: "bad",
      availableZ: [0],
    }

    const tree = new TargetTree([validTarget, infiniteTarget])
    expect(tree.getTargetsInArea(1, 1, 1, 1)).toEqual([validTarget])
    expect(tree.getTargetsInArea(1, 1, Number.POSITIVE_INFINITY, 1)).toEqual([])
  })
})

describe("getPointKey", () => {
  test("normalizes -0.0000 to 0.0000 so near-zero coordinates produce identical keys", () => {
    expect(
      getPointKey({
        x: -0.00001,
        y: -0,
        layer: "top",
      }),
    ).toBe("0.0000,0.0000,top")
  })
})

describe("limitVisualizations", () => {
  test("preserves coordinateSystem, title, and other graphics fields when reducing objects", () => {
    const graphics = {
      coordinateSystem: "cartesian" as const,
      title: "debug",
      points: Array.from({ length: 20 }, (_, i) => ({ x: i, y: i })),
      texts: [{ x: 0, y: 0, text: "keep me" }],
    }

    const limited = limitVisualizations(graphics, 5)
    expect(limited.coordinateSystem).toBe("cartesian")
    expect(limited.title).toBe("debug")
    expect(limited.texts).toEqual([{ x: 0, y: 0, text: "keep me" }])
  })
})
