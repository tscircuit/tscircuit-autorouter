import { expect, test } from "bun:test"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { KrtAutoroutingPipelineSolver } from "lib/testing/KrtAutoroutingPipelineSolver"
import type { SimpleRouteJson } from "lib/types"
import {
  convertToCircuitJson,
  createPcbBoardElement,
} from "lib/utils/convertToCircuitJson"
import "../fixtures/svg-matcher"

test("renders both terminals of a short KRT connection", async () => {
  const inputSrj: SimpleRouteJson = {
    layerCount: 1,
    minTraceWidth: 0.1,
    bounds: { minX: -0.3, maxX: 0.3, minY: -0.2, maxY: 0.2 },
    obstacles: [-0.09, 0.09].map((x, index) => ({
      type: "rect",
      center: { x, y: 0 },
      width: 0.07,
      height: 0.07,
      layers: ["top"],
      connectedTo: [
        `pcb_smtpad_${index}`,
        `pcb_port_${index}`,
        "short_connection",
      ],
      circuitJsonMetadata: { pcb_smtpad_id: `pcb_smtpad_${index}` },
    })),
    connections: [
      {
        name: "short_connection",
        pointsToConnect: [
          { x: -0.09, y: 0, layer: "top", pcb_port_id: "pcb_port_0" },
          { x: 0.09, y: 0, layer: "top", pcb_port_id: "pcb_port_1" },
        ],
      },
    ],
  }
  const solver = new KrtAutoroutingPipelineSolver(inputSrj, {
    krtOptions: { clearance: 0.1 },
  })
  solver.solve()
  expect(solver.solved).toBe(true)
  const circuitJson = convertToCircuitJson(
    inputSrj,
    solver.getOutputSimplifiedPcbTraces(),
  )
  const svg = convertCircuitJsonToPcbSvg(
    [createPcbBoardElement(inputSrj), ...circuitJson],
    {
      width: 620,
      height: 330,
      backgroundColor: "white",
      includeVersion: false,
    },
  )
  await expect(svg).toMatchSvgSnapshot(import.meta.path, { tolerance: 0 })
})
