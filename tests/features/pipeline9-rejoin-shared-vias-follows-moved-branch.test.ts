import { expect, test } from "bun:test"
import { rejoinPipeline9SharedVias } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/rejoinPipeline9SharedVias"
import type { HighDensityRoute } from "lib/types/high-density-types"

test("pipeline9 puts branches back on a shared via one branch moved away from", (): void => {
  // Three branches of one net change layer together at (1, 0).
  const branch = {
    rootConnectionName: "net",
    traceThickness: 0.1,
    viaDiameter: 0.3,
    vias: [{ x: 1, y: 0 }],
  }
  const stays: HighDensityRoute = {
    ...branch,
    connectionName: "stays",
    route: [
      { x: 0, y: 2, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 0, z: 1 },
      { x: 0, y: -2, z: 1 },
    ],
  }
  const moves: HighDensityRoute = {
    ...branch,
    connectionName: "moves",
    route: [
      { x: 2, y: 2, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 0, z: 1 },
      { x: 2, y: -2, z: 1 },
    ],
  }
  const drops: HighDensityRoute = {
    ...branch,
    connectionName: "drops",
    route: [
      { x: 3, y: 2, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1, y: 0, z: 1 },
      { x: 3, y: -2, z: 1 },
    ],
  }
  // Repair moved one branch's copy of the via alone and took the layer
  // change out of another branch.
  const movedBranch: HighDensityRoute = {
    ...moves,
    vias: [{ x: 1.03, y: 0.02 }],
    route: [
      { x: 2, y: 2, z: 0 },
      { x: 1.03, y: 0.02, z: 0 },
      { x: 1.03, y: 0.02, z: 1 },
      { x: 2, y: -2, z: 1 },
    ],
  }
  const droppedBranch: HighDensityRoute = {
    ...drops,
    vias: [],
    route: [
      { x: 3, y: 2, z: 0 },
      { x: 3, y: -2, z: 0 },
    ],
  }

  const rejoinedRoutes = rejoinPipeline9SharedVias(
    [stays, moves, drops],
    [stays, movedBranch, droppedBranch],
  )

  expect(rejoinedRoutes).toEqual([
    {
      ...stays,
      vias: [{ x: 1.03, y: 0.02 }],
      route: [
        { x: 0, y: 2, z: 0 },
        { x: 1.03, y: 0.02, z: 0 },
        { x: 1.03, y: 0.02, z: 1 },
        { x: 0, y: -2, z: 1 },
      ],
    },
    movedBranch,
    droppedBranch,
  ])
})
