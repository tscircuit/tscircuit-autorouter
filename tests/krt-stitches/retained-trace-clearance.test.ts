import { expect, test } from "bun:test"
import { addKrtStitchesToTraces } from "lib/testing/addKrtStitchesToTraces"
import { assertKrtStitchesClear } from "lib/testing/assertKrtStitchesClear"
import type { SimpleRouteJson } from "lib/types"

test("rejects a legacy short stitch that overlaps retained foreign copper", () => {
  const inputSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -1, maxX: 1, minY: -1, maxY: 1 },
    obstacles: [],
    connections: [],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "retained_trace",
        connection_name: "foreign",
        route: [
          { route_type: "wire", x: 0, y: -0.5, layer: "top", width: 0.1 },
          { route_type: "wire", x: 0, y: 0.5, layer: "top", width: 0.1 },
        ],
      },
    ],
  }
  const traces = addKrtStitchesToTraces({
    traces: [],
    stitches: [
      {
        connectionName: "signal",
        from: { x: -0.09, y: 0, layer: "top" },
        to: { x: 0.09, y: 0, layer: "top" },
      },
    ],
    width: inputSrj.minTraceWidth,
  })

  expect(() =>
    assertKrtStitchesClear({
      inputSrj,
      traces,
      firstStitchIndex: 0,
      clearance: 0.1,
    }),
  ).toThrow(/Unsafe KRT stitch.*accidental contact/)
})
