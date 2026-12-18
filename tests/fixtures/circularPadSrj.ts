import type { SimpleRouteJson } from "lib/types"

type ImportedPad = Omit<SimpleRouteJson["obstacles"][number], "type"> & {
  type: "rect" | "oval"
}

const circularPad: ImportedPad = {
  type: "oval",
  center: { x: 0, y: 0 },
  width: 1,
  height: 1,
  layers: ["top"],
  connectedTo: ["pcb_smtpad_1", "pcb_port_1"],
  circuitJsonMetadata: { pcb_smtpad_id: "pcb_smtpad_1" },
}

// Imported SRJ contains oval pads even though the routing type lists rectangles.
export const circularPadSrj = {
  layerCount: 1,
  minTraceWidth: 0.1,
  bounds: { minX: -1, maxX: 1, minY: -1, maxY: 1 },
  obstacles: [circularPad],
  connections: [],
} as SimpleRouteJson
