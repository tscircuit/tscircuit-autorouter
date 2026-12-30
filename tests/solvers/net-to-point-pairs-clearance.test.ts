import { expect, test } from "bun:test"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import type { SimpleRouteJson } from "lib/types"
import { getInitiallyConnectedMapFromSimpleRouteJson } from "lib/utils/get-initially-connected-map-from-simple-route-json"

type PairClearance = [pair: string, clearance: number | undefined]

function solveTriangle(
  clearances: { AB?: number; AC?: number; BC?: number },
): PairClearance[] {
  const a = { x: 0, y: 0, layer: "top", pointId: "A" }
  const b = { x: 4, y: 0, layer: "top", pointId: "B" }
  const c = { x: 1, y: 1, layer: "top", pointId: "C" }
  const srj: SimpleRouteJson = {
    bounds: { minX: -1, maxX: 5, minY: -1, maxY: 2 },
    layerCount: 2,
    minTraceWidth: 0.15,
    obstacles: [],
    connections: [
      { name: "AC", pointsToConnect: [a, c], minTraceClearance: clearances.AC },
      { name: "BC", pointsToConnect: [b, c], minTraceClearance: clearances.BC },
      { name: "AB", pointsToConnect: [a, b], minTraceClearance: clearances.AB },
    ],
  }
  const solver = new NetToPointPairsSolver(
    srj,
    {},
    getInitiallyConnectedMapFromSimpleRouteJson(srj),
  )
  solver.solve()
  return solver.newConnections
    .map<PairClearance>(({ pointsToConnect, minTraceClearance }) => [
      pointsToConnect.map((point) => point.pointId).sort().join(""),
      minTraceClearance,
    ])
    .sort()
}

test("clearance keeps the longest pair even when it closes a cycle", (): void => {
  expect(solveTriangle({})).toEqual([["AC", undefined], ["BC", undefined]])
  expect(solveTriangle({ AB: 0.5 })).toEqual([["AB", 0.5], ["AC", undefined]])

  expect(solveTriangle({ AB: 0.5, AC: 0.2, BC: 0.3 })).toEqual([
    ["AB", 0.5],
    ["AC", 0.2],
    ["BC", 0.3],
  ])
})
