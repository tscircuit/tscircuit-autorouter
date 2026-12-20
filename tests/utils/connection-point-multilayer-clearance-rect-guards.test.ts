import { describe, expect, test } from "bun:test"
import type { ConnectionPoint, Obstacle } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"
import {
  getConnectionPointLayers,
  isMultiLayerConnectionPoint,
  isSingleLayerConnectionPoint,
} from "lib/utils/connection-point-utils"
import { getMinDistBetweenEnteringPoints } from "lib/utils/getMinDistBetweenEnteringPoints"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { isExistingMultilayerObstacle } from "lib/utils/isExistingMultilayerObstacle"
import { isPointInRect } from "lib/utils/isPointInRect"

describe("connection-point-utils", () => {
  test("treats explicitly undefined layer/layers properties as absent instead of conflicting", () => {
    const singleWithUndefinedLayers = {
      x: 1,
      y: 2,
      layer: "top",
      layers: undefined,
    } as unknown as ConnectionPoint
    expect(isSingleLayerConnectionPoint(singleWithUndefinedLayers)).toBe(true)
    expect(getConnectionPointLayers(singleWithUndefinedLayers)).toEqual(["top"])

    const multiWithUndefinedLayer = {
      x: 1,
      y: 2,
      layer: undefined,
      layers: ["top", "bottom"],
    } as unknown as ConnectionPoint
    expect(isMultiLayerConnectionPoint(multiWithUndefinedLayer)).toBe(true)
    expect(getConnectionPointLayers(multiWithUndefinedLayer)).toEqual([
      "top",
      "bottom",
    ])
  })
})

describe("isExistingMultilayerObstacle", () => {
  test("counts distinct layers and falls back from empty __zLayers to layers", () => {
    expect(
      isExistingMultilayerObstacle({
        type: "rect",
        center: { x: 0, y: 0 },
        width: 1,
        height: 1,
        layers: ["top", "top"],
        connectedTo: [],
      } as Obstacle),
    ).toBe(false)

    expect(
      isExistingMultilayerObstacle({
        type: "rect",
        center: { x: 0, y: 0 },
        width: 1,
        height: 1,
        layers: ["top", "bottom"],
        __zLayers: [],
        connectedTo: [],
      } as Obstacle),
    ).toBe(true)
  })
})

describe("getViaToPadClearance", () => {
  test("ignores non-finite clearance values instead of returning NaN", () => {
    expect(
      getViaToPadClearance({
        minViaEdgeToPadEdgeClearance: 0.2,
        minPadEdgeToPadEdgeClearance: Number.NaN,
      }),
    ).toBe(0.2)
    expect(
      getViaToPadClearance({
        minViaEdgeToPadEdgeClearance: Number.NaN,
        minPadEdgeToPadEdgeClearance: 0.15,
      }),
    ).toBe(0.15)
    expect(
      getViaToPadClearance({
        minViaEdgeToPadEdgeClearance: Number.NaN,
        minPadEdgeToPadEdgeClearance: Number.POSITIVE_INFINITY,
      }),
    ).toBeUndefined()
  })
})

describe("getMinDistBetweenEnteringPoints", () => {
  test("skips non-finite point coordinates and avoids squaring overflow", () => {
    const node = {
      capacityMeshNodeId: "n1",
      center: { x: 0, y: 0 },
      width: 10,
      height: 10,
      portPoints: [
        { x: Number.NaN, y: 0, z: 0, connectionName: "c0" },
        { x: 0, y: 0, z: 0, connectionName: "c1" },
        { x: 3, y: 4, z: 0, connectionName: "c2" },
      ],
    } as unknown as NodeWithPortPoints
    expect(getMinDistBetweenEnteringPoints(node)).toBeCloseTo(5, 10)
  })
})

describe("isPointInRect", () => {
  test("returns false for non-finite coordinates or dimensions", () => {
    expect(
      isPointInRect(
        { x: 0, y: 0 },
        {
          center: { x: 0, y: 0 },
          width: Number.POSITIVE_INFINITY,
          height: 2,
        },
      ),
    ).toBe(false)
    expect(
      isPointInRect(
        { x: 0, y: 0 },
        {
          center: { x: 0, y: 0 },
          width: 4,
          height: 4,
        },
      ),
    ).toBe(true)
  })
})
