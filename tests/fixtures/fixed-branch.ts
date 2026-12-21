import type { SimpleRouteJson } from "lib/types"

export function fixedBranch(endX: number): SimpleRouteJson {
  const points = [
    { x: 0, y: 0, layer: "top", pcb_port_id: "left" },
    { x: 6, y: 0, layer: "top", pcb_port_id: "right" },
    { x: 6, y: 2, layer: "top", pcb_port_id: "tap" },
  ]
  return {
    layerCount: 2,
    minTraceWidth: 0.1,
    minTraceToPadEdgeClearance: 0.1,
    minViaPadDiameter: 0.3,
    minViaHoleDiameter: 0.2,
    bounds: { minX: -1, minY: -1, maxX: 7, maxY: 3 },
    connections: [{ name: "branch", pointsToConnect: points }],
    obstacles: points.map(({ x, y }) => ({
      type: "rect",
      layers: ["top"],
      center: { x, y },
      width: 0.4,
      height: 0.4,
      connectedTo: ["lane", "branch", "left", "right", "tap"],
    })),
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "existing",
        connection_name: "lane",
        connectsTo: ["right", "left"],
        isFixed: true,
        route: [
          { route_type: "wire", x: 6, y: 0, width: 0.1, layer: "top" },
          { route_type: "wire", x: endX, y: 0, width: 0.1, layer: "top" },
        ],
      },
    ],
  }
}
