import type { RoutingProblem } from "../../lib/solvers/NegotiatedRoutingSolver/NegotiatedRoutingSolver"

export function makeBoard(): RoutingProblem {
  return {
    board: {
      outline: [
        { x: -5, y: -4 },
        { x: 5, y: -4 },
        { x: 5, y: 4 },
        { x: -5, y: 4 },
      ],
      pitch: 0.1,
      anchor: { x: 0, y: 0 },
      layers: ["top", "bottom"],
      viaDiameter: 0.4,
      clearance: 0.12,
      edgeClearance: 0.2,
      holeClearance: 0.25,
      nets: [],
      obstacles: [],
    },
    joined: [],
    timing: [],
  }
}

export function contact(id: string, [x, y]: [number, number]) {
  return { id, x, y, layers: ["top"] }
}
