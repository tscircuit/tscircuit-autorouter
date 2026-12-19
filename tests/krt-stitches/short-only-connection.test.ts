import { expect, test } from "bun:test"
import { addKrtStitchesToTraces } from "lib/testing/addKrtStitchesToTraces"

test("a connection consisting entirely of a short stitch is retained", () => {
  const result = addKrtStitchesToTraces({
    traces: [],
    stitches: [
      {
        connectionName: "short",
        from: { x: 0, y: 0.1, layer: "top" },
        to: { x: 0, y: 0, layer: "top" },
      },
    ],
    width: 0.1,
  })
  expect(result).toHaveLength(1)
  expect(result[0].connection_name).toBe("short")
  expect(result[0].route).toHaveLength(2)
})
