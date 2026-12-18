import { expect, test } from "bun:test"
import { addKrtStitchesToTraces } from "lib/testing/addKrtStitchesToTraces"
import type { SimplifiedPcbTraces } from "lib/types"

test("an interior-terminal stitch does not add a jump from a distant trace end", () => {
  const traces: SimplifiedPcbTraces = [
    {
      type: "pcb_trace",
      pcb_trace_id: "existing",
      connection_name: "net",
      route: [
        { route_type: "wire", x: -4, y: 0, layer: "top", width: 0.1 },
        { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
        { route_type: "wire", x: 4, y: 4, layer: "top", width: 0.1 },
      ],
    },
  ]
  const before = structuredClone(traces)
  const result = addKrtStitchesToTraces({
    traces,
    stitches: [
      {
        connectionName: "net",
        from: { x: 0, y: 0.1, layer: "top" },
        to: { x: 0, y: 0, layer: "top" },
      },
    ],
    width: 0.1,
  })
  expect(traces).toEqual(before)
  expect(result[0]).toEqual(before[0])
  expect(result).toHaveLength(2)
  expect(result[1].route).toHaveLength(2)
  expect(result[1].route[0]).toMatchObject({ x: 0, y: 0.1 })
  expect(result[1].route[1]).toMatchObject({ x: 0, y: 0 })
})
