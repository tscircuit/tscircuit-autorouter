import { expect, test } from "bun:test"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { getDrcErrors } from "lib/testing/getDrcErrors"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import "../fixtures/svg-matcher"

test("renders the actual copper at a circular pad corner", async () => {
  const inputSrj: SimpleRouteJson = {
    layerCount: 1,
    minTraceWidth: 0.1,
    bounds: { minX: -1, maxX: 1, minY: -1, maxY: 1 },
    obstacles: [{
      type: "oval",
      center: { x: 0, y: 0 },
      width: 1,
      height: 1,
      layers: ["top"],
      connectedTo: ["pcb_smtpad_1", "pcb_port_1"],
      circuitJsonMetadata: { pcb_smtpad_id: "pcb_smtpad_1" },
    }],
    connections: [],
  }
  const trace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "pcb_trace_signal",
    connection_name: "signal",
    route: [
      { route_type: "wire", x: -0.7, y: 0.4, layer: "top", width: 0.1 },
      { route_type: "wire", x: -0.4, y: 0.7, layer: "top", width: 0.1 },
    ],
  }
  const circuitJson = convertToCircuitJson(inputSrj, [trace])
  const { errors } = getDrcErrors(circuitJson, { traceClearance: 0.1, includeTraceContinuity: false })
  const svg = convertCircuitJsonToPcbSvg([...circuitJson, ...errors], {
    viewport: inputSrj.bounds,
    width: 620,
    height: 330,
    backgroundColor: "white",
    shouldDrawErrors: true,
    includeVersion: false,
  })
  await expect(svg).toMatchSvgSnapshot(import.meta.path, { tolerance: 0 })
})
