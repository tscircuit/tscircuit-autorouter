import { expect, test } from "bun:test"
import { PriorityQueue } from "lib/data-structures/PriorityQueue"
import {
  type Node as CandidateNode,
  SingleRouteCandidatePriorityQueue,
} from "lib/data-structures/SingleRouteCandidatePriorityQueue"
import { DSU } from "lib/utils/dsu"
import { findPointToGetAroundCircle } from "lib/utils/findPointToGetAroundCircle"
import {
  getUniqueValidZLayersFromLayerNames,
  mapLayerNameToZ,
} from "lib/utils/mapLayerNameToZ"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"

test("findPointToGetAroundCircle returns finite E outside circle for diametrically opposite points", () => {
  const circle = { center: { x: 0, y: 0 }, radius: 2 }

  // Outside circle, diametrically opposite across center -> midpoint of B & D lands on circle center
  const resOutside = findPointToGetAroundCircle(
    { x: -5, y: 0 },
    { x: 5, y: 0 },
    circle,
  )
  expect(Number.isFinite(resOutside.E.x)).toBe(true)
  expect(Number.isFinite(resOutside.E.y)).toBe(true)
  expect(Math.hypot(resOutside.E.x, resOutside.E.y)).toBeGreaterThan(
    circle.radius,
  )

  // Inside circle, diametrically opposite across center -> midAC lands on circle center
  const resInside = findPointToGetAroundCircle(
    { x: -1, y: 0 },
    { x: 1, y: 0 },
    circle,
  )
  expect(Number.isFinite(resInside.E.x)).toBe(true)
  expect(Number.isFinite(resInside.E.y)).toBe(true)
  expect(Math.hypot(resInside.E.x, resInside.E.y)).toBeGreaterThan(
    circle.radius,
  )
})

test("DSU handles unknown IDs, prototype keys, and deep chains without corrupting sets or overflowing stack", () => {
  const dsu = new DSU(["a", "b"])
  expect(dsu.find("unknown1")).toBe("unknown1")
  expect(dsu.find("unknown2")).toBe("unknown2")
  expect(dsu.find("unknown1")).not.toBe(dsu.find("unknown2"))
  expect(dsu.getGroup("unknown1")).toEqual(["unknown1"])

  // Prototype property names must not collide with Object.prototype
  expect(dsu.find("toString")).toBe("toString")
  expect(dsu.find("constructor")).toBe("constructor")

  // Deep chain must not overflow the call stack
  const chainSize = 50_000
  const ids = Array.from({ length: chainSize }, (_, i) => `n${i}`)
  const deepDsu = new DSU(ids)
  for (let i = 1; i < chainSize; i++) {
    deepDsu.union(ids[i]!, ids[i - 1]!)
  }
  expect(deepDsu.find(ids[0]!)).toBe(deepDsu.find(ids[chainSize - 1]!))
})

test("mapLayerNameToZ only parses valid inner<N> layer names", () => {
  expect(mapLayerNameToZ("top", 4)).toBe(0)
  expect(mapLayerNameToZ("bottom", 4)).toBe(3)
  expect(mapLayerNameToZ("inner1", 4)).toBe(1)
  expect(Number.isNaN(mapLayerNameToZ("layer2", 4))).toBe(true)
  expect(Number.isNaN(mapLayerNameToZ("inner1foo", 4))).toBe(true)
  expect(
    getUniqueValidZLayersFromLayerNames(["layer2", "inner1foo"], 4),
  ).toEqual([])
})

test("mapZToLayerName rejects non-integer and NaN z values", () => {
  expect(mapZToLayerName(0, 4)).toBe("top")
  expect(mapZToLayerName(1, 4)).toBe("inner1")
  expect(mapZToLayerName(3, 4)).toBe("bottom")
  expect(() => mapZToLayerName(Number.NaN, 4)).toThrow()
  expect(() => mapZToLayerName(1.5, 4)).toThrow()
})

test("PriorityQueue and SingleRouteCandidatePriorityQueue guard negative/non-positive limits", () => {
  const pq = new PriorityQueue([{ f: 1 }, { f: 2 }, { f: 3 }], -1)
  expect(pq.size).toBe(0)
  pq.enqueue({ f: 0 })
  expect(pq.size).toBe(0)

  const makeNode = (f: number): CandidateNode => ({
    x: 0,
    y: 0,
    z: 0,
    g: 0,
    h: f,
    f,
    parent: null,
  })
  const candPq = new SingleRouteCandidatePriorityQueue([
    makeNode(1),
    makeNode(2),
    makeNode(3),
  ])
  expect(candPq.getTopN(-1)).toEqual([])
  expect(candPq.getTopN(0)).toEqual([])
  expect(candPq.getTopN(Number.NaN)).toEqual([])
  expect(candPq.getTopN(2).map((n) => n.f)).toEqual([1, 2])
})
