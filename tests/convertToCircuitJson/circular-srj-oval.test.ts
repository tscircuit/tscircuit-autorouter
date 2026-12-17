import { expect, test } from "bun:test"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { getDrcErrors } from "lib/testing/getDrcErrors"
import type { SimplifiedPcbTrace } from "lib/types"
import { circularPadSrj } from "../fixtures/circularPadSrj"

test("a circular SRJ oval keeps its copper outline during DRC conversion", () => {
  const trace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "signal",
    connection_name: "signal",
    route: [
      { route_type: "wire", x: -0.7, y: 0.4, layer: "top", width: 0.1 },
      { route_type: "wire", x: -0.4, y: 0.7, layer: "top", width: 0.1 },
    ],
  }
  const circuit = convertToCircuitJson(circularPadSrj, [trace])
  expect(
    circuit.find((element) => element.type === "pcb_smtpad"),
  ).toMatchObject({ shape: "circle", radius: 0.5 })
  const options = { traceClearance: 0.1, includeTraceContinuity: false }
  expect(getDrcErrors(circuit, options).errors).toHaveLength(0)
  trace.route = [
    { route_type: "wire", x: -1, y: 0, layer: "top", width: 0.1 },
    { route_type: "wire", x: 1, y: 0, layer: "top", width: 0.1 },
  ]
  const { errors } = getDrcErrors(
    convertToCircuitJson(circularPadSrj, [trace]),
    options,
  )
  expect(errors.length).toBeGreaterThan(0)
})
