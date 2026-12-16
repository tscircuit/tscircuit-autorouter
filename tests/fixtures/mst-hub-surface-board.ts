import type { BgaEscapeBoard } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"

/** Board-world millimetres, +X right and +Y up. The inner keepout prevents drilling. */
export const getMstHubSurfaceBoard = (): BgaEscapeBoard => {
  const pads = Array.from({ length: 16 }, (_, ball) => ({
    type: "rect" as const,
    shape: "circle" as const,
    componentId: "BGA",
    center: { x: (ball % 4) * 0.65, y: Math.floor(ball / 4) * 0.65 },
    width: 0.35,
    height: 0.35,
    layers: ["top"],
    connectedTo: [ball < 3 ? "signal" : `foreign_${ball}`, `pad_${ball}`],
    circuitJsonMetadata: {
      pcb_smtpad_id: `pad_${ball}`,
      pcb_port_id: `pad_${ball}`,
    },
  }))
  const points = pads
    .slice(0, 3)
    .map((pad, ball) => ({
      ...pad.center,
      layer: "top",
      pcb_port_id: `pad_${ball}`,
    }))
  return {
    inputSrj: {
      layerCount: 4,
      minTraceWidth: 0.093,
      minViaPadDiameter: 0.3,
      minViaHoleDiameter: 0.1,
      minTraceToPadEdgeClearance: 0.1,
      minViaEdgeToPadEdgeClearance: 0.1,
      minViaHoleEdgeToViaHoleEdgeClearance: 0.2,
      allowBlindAndBuriedVias: false,
      bounds: { minX: -4, maxX: 4, minY: -4, maxY: 4 },
      connections: [{ name: "signal", pointsToConnect: points }],
      obstacles: [
        ...pads,
        {
          type: "rect",
          center: { x: 0, y: 0 },
          width: 8,
          height: 8,
          layers: ["inner1"],
          connectedTo: ["no_drill_space"],
        },
      ],
      traces: [
        {
          type: "pcb_trace",
          pcb_trace_id: "supplied_inner_signal",
          connection_name: "foreign_inner_signal",
          isFixed: true,
          route: [
            { route_type: "wire", x: -3, y: -3, layer: "inner2", width: 0.1 },
            { route_type: "wire", x: -2, y: -3, layer: "inner2", width: 0.1 },
          ],
        },
      ],
    },
    pointPairs: [
      {
        name: "signal_mst0",
        rootConnectionName: "signal",
        pointsToConnect: [points[0]!, points[1]!],
      },
      {
        name: "signal_mst1",
        rootConnectionName: "signal",
        pointsToConnect: [points[0]!, points[2]!],
      },
    ],
    components: [
      {
        componentId: "BGA",
        componentKind: "bga",
        bounds: {
          __type: "rect",
          minX: -0.175,
          maxX: 2.125,
          minY: -0.175,
          maxY: 2.125,
        },
      },
    ],
  }
}
