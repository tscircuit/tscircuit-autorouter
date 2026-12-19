import { expect, test } from "bun:test"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { getDrcErrors } from "lib/testing/getDrcErrors"
import type { SimplifiedPcbTrace } from "lib/types"
import {
  convertToCircuitJson,
  createPcbBoardElement,
} from "lib/utils/convertToCircuitJson"
import { circularPadSrj } from "../fixtures/circularPadSrj"
import "../fixtures/svg-matcher"

test("renders the actual copper at a circular pad corner", async () => {
  const trace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "pcb_trace_signal",
    connection_name: "signal",
    route: [
      { route_type: "wire", x: -0.7, y: 0.4, layer: "top", width: 0.1 },
      { route_type: "wire", x: -0.4, y: 0.7, layer: "top", width: 0.1 },
    ],
  }
  const circuitJson = convertToCircuitJson(circularPadSrj, [trace])
  const { errors } = getDrcErrors(circuitJson, {
    traceClearance: 0.1,
    includeTraceContinuity: false,
  })
  const svg = convertCircuitJsonToPcbSvg(
    [createPcbBoardElement(circularPadSrj), ...circuitJson, ...errors],
    {
      width: 620,
      height: 330,
      backgroundColor: "white",
      shouldDrawErrors: true,
      includeVersion: false,
    },
  )
  await expect(svg).toMatchSvgSnapshot(import.meta.path, { tolerance: 0 })
})
