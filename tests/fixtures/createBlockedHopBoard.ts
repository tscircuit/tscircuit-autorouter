import type { ConnectionPoint, Obstacle, SimpleRouteJson } from "lib/types"

type BoardPoint = { x: number; y: number }
export type Turn = (point: BoardPoint) => BoardPoint
/** Corners of a copper rectangle, in mm. */
type RectBounds = [minX: number, minY: number, maxX: number, maxY: number]

type PadSpec = { id: string; bounds: RectBounds; layers: string[] }

const INNER_LAYERS = ["inner1", "inner2"]
const LOWER_LAYERS = [...INNER_LAYERS, "bottom"]
const ALL_LAYERS = ["top", ...LOWER_LAYERS]
const CONNECTED_PADS: PadSpec[] = [
  { id: "near", bounds: [-0.75, -0.15, -0.45, 0.15], layers: ["top"] },
  { id: "far", bounds: [0.45, -0.15, 0.75, 0.15], layers: ["top"] },
  { id: "detour", bounds: [-0.8, -1.7, -0.4, -1.3], layers: ["top"] },
]
const BLOCKING_COPPER: PadSpec[] = [
  { id: "wall", bounds: [-0.1, -2.5, 0.1, 1], layers: ["top"] },
  { id: "cap", bounds: [-2, 0.8, 2, 1], layers: ALL_LAYERS },
  { id: "low-north", bounds: [-2, -1.2, 0.1, 0.8], layers: LOWER_LAYERS },
  { id: "low-south", bounds: [-2, -2.5, 2, -1.8], layers: LOWER_LAYERS },
  { id: "low-west", bounds: [-2, -1.8, -0.9, -1.2], layers: LOWER_LAYERS },
  { id: "inner-east", bounds: [-0.3, -1.8, 0.1, -1.2], layers: INNER_LAYERS },
]

/**
 * Three pads of one net. A wall separates the two nearest ones on their own
 * layer, and copper of another net leaves the middle of the third pad as the
 * only place near them to reach the bottom layer. So one connection has to
 * change layers inside a pad that it does not end on.
 */
export function createBlockedHopBoard(turn: Turn): SimpleRouteJson {
  const createPad = (pad: PadSpec, net: string): Obstacle => {
    const { id, bounds, layers } = pad
    const [minX, minY, maxX, maxY] = bounds
    const a = turn({ x: minX, y: minY })
    const b = turn({ x: maxX, y: maxY })
    return {
      type: "rect",
      componentId: "U1",
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
      layers,
      connectedTo: [id, net],
      circuitJsonMetadata: { pcb_smtpad_id: id },
    }
  }
  const pads = CONNECTED_PADS.map((pad) => createPad(pad, "gnd"))
  const corners = [turn({ x: -2, y: -2.5 }), turn({ x: 2, y: 1 })]
  return {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaPadDiameter: 0.35,
    minViaHoleDiameter: 0.15,
    minTraceToPadEdgeClearance: 0.1,
    minViaEdgeToPadEdgeClearance: 0.1,
    minViaHoleEdgeToViaHoleEdgeClearance: 0.1,
    allowViaInPad: true,
    bounds: {
      minX: Math.min(...corners.map((corner) => corner.x)),
      maxX: Math.max(...corners.map((corner) => corner.x)),
      minY: Math.min(...corners.map((corner) => corner.y)),
      maxY: Math.max(...corners.map((corner) => corner.y)),
    },
    obstacles: [
      ...pads,
      ...BLOCKING_COPPER.map((pad) => createPad(pad, "other")),
    ],
    connections: [
      {
        name: "gnd",
        pointsToConnect: pads.map(
          (pad): ConnectionPoint => ({
            ...pad.center,
            layer: "top",
            pcb_port_id: pad.connectedTo[0],
          }),
        ),
      },
    ],
    // Fixed copper is what makes the pipeline offer via-in-pad lands.
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "fixed",
        connection_name: "other",
        isFixed: true,
        route: [
          {
            ...turn({ x: 0, y: -2 }),
            route_type: "wire",
            width: 0.1,
            layer: "top",
          },
          {
            ...turn({ x: 0, y: 0.5 }),
            route_type: "wire",
            width: 0.1,
            layer: "top",
          },
        ],
      },
    ],
  }
}
