import { expect, test } from "bun:test"
import { TraceClearanceIndex } from "lib/utils/autorouting-drc/TraceClearanceIndex"

test("only a rule within reach of the copper on a shared layer widens a search", () => {
  const index = new TraceClearanceIndex()
  const segment = { minX: -1, maxX: 1, minY: 0, maxY: 0 }
  index.add(segment, ["top"], 0.5, 0.1)
  index.add(segment, ["bottom"], 2)
  index.add({ ...segment, minY: 10, maxY: 10 }, ["top"], 3)
  const nearby = { ...segment, minY: 0.65, maxY: 0.65 }
  expect(index.getClearance(nearby, "top", 0.1)).toBe(0.5)
  expect(index.getClearance(nearby, ["top", "bottom"], 0.1)).toBe(2)
  expect(index.getClearance(nearby, "inner1", 0.1)).toBe(0)
  expect(index.getClearance(nearby, "top", 0.02)).toBe(0)
  expect(index.getClearance({ ...segment, minY: 5, maxY: 5 }, "top")).toBe(0)
})
