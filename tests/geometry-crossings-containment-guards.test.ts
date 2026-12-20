import { describe, expect, test } from "bun:test"
import { doRectsOverlap } from "lib/utils/doRectsOverlap"
import { getIntraNodeCrossingsFromSegments } from "lib/utils/getIntraNodeCrossingsFromSegments"
import { getIntraNodeCrossingsUsingCircle } from "lib/utils/getIntraNodeCrossingsUsingCircle"
import { doesSegmentCrossPolygonBoundary } from "lib/utils/polygonContainment"

describe("getIntraNodeCrossingsUsingCircle", () => {
  test("clamps boundary projections so slight corner overshoots do not invert perimeter order into false crossings", () => {
    // 10x10 square centered at (5, 5): xmin=0, xmax=10, ymin=0, ymax=10
    // Chord A goes from top edge (5, 10) to slightly past top-right (10.5, 10) [clamped t=10].
    // Chord B goes from right edge (10, 9.8) [t=10.2] to bottom-right (10, 0) [t=20].
    // Without clamping, A gets [5, 10.5] which interleaves [10.2, 20] -> false crossing!
    const node: any = {
      capacityMeshNodeId: "node_0",
      center: { x: 5, y: 5 },
      width: 10,
      height: 10,
      portPoints: [
        { connectionName: "A", x: 5, y: 10, z: 0 },
        { connectionName: "A", x: 10.5, y: 10, z: 0 },
        { connectionName: "B", x: 10, y: 9.8, z: 0 },
        { connectionName: "B", x: 10, y: 0, z: 0 },
      ],
    }

    expect(getIntraNodeCrossingsUsingCircle(node).numSameLayerCrossings).toBe(0)
  })
})

describe("doesSegmentCrossPolygonBoundary", () => {
  test("detects concave bridge segments whose endpoints lie on opposing walls with midpoint outside", () => {
    const uShape = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 7, y: 10 },
      { x: 7, y: 3 },
      { x: 3, y: 3 },
      { x: 3, y: 10 },
      { x: 0, y: 10 },
    ]

    expect(
      doesSegmentCrossPolygonBoundary({
        start: { x: 3, y: 7 },
        end: { x: 7, y: 7 },
        polygon: uShape,
      }),
    ).toBe(true)
  })
})

describe("getIntraNodeCrossingsFromSegments", () => {
  test("ignores segments with undefined assignedPoints instead of throwing", () => {
    const result = getIntraNodeCrossingsFromSegments([
      { assignedPoints: undefined } as any,
      {
        assignedPoints: [
          { connectionName: "A", point: { x: 0, y: 0, z: 0 } },
          { connectionName: "A", point: { x: 10, y: 10, z: 0 } },
        ],
      } as any,
    ])
    expect(result).toEqual({
      numSameLayerCrossings: 0,
      numEntryExitLayerChanges: 0,
      numTransitionCrossings: 0,
    })
  })
})

describe("doRectsOverlap", () => {
  test("returns false for negative or non-finite rectangle dimensions", () => {
    expect(
      doRectsOverlap(
        { center: { x: 0, y: 0 }, width: -10, height: 10 },
        { center: { x: 0, y: 0 }, width: 20, height: 20 },
      ),
    ).toBe(false)

    expect(
      doRectsOverlap(
        { center: { x: 0, y: 0 }, width: 10, height: Number.NaN },
        { center: { x: 0, y: 0 }, width: 20, height: 20 },
      ),
    ).toBe(false)
  })
})
