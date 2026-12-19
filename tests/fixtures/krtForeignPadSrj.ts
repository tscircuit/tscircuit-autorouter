import type { SimpleRouteJson } from "lib/types"

const signalPoints = [0, 0.28].map((x, index) => ({
  x,
  y: 0,
  layer: "top",
  pcb_port_id: `pcb_port_${index}`,
}))
const foreignPoint = { x: 0.14, y: 0, layer: "top", pcb_port_id: "pcb_port_2" }

export const krtForeignPadSrj: SimpleRouteJson = {
  layerCount: 2,
  minTraceWidth: 0.2,
  bounds: { minX: -1, maxX: 1, minY: -1, maxY: 1 },
  obstacles: [...signalPoints, foreignPoint].map((point, index) => ({
    type: "rect",
    center: { x: point.x, y: point.y },
    width: 0.02,
    height: 0.02,
    layers: ["top"],
    connectedTo: [`pcb_smtpad_${index}`, point.pcb_port_id],
  })),
  connections: [
    { name: "signal", pointsToConnect: signalPoints },
    { name: "foreign", pointsToConnect: [foreignPoint] },
  ],
}
