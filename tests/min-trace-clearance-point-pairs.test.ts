import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import type { SimpleRouteJson } from "lib/types"

test("path and pin clearances only increase the corresponding pairs of a shared net", () => {
  const points = ["a", "b", "c", "d"].map((pointId, x) => ({
    x,
    y: 0,
    layer: "top",
    pointId,
  }))
  const srj: SimpleRouteJson = {
    minTraceWidth: 0.2,
    layerCount: 2,
    bounds: { minX: -1, minY: -1, maxX: 4, maxY: 1 },
    obstacles: [],
    connections: [
      { name: "net", pointsToConnect: points, minTraceClearance: 0.2 },
      {
        name: "path",
        source_trace_id: "path",
        pointsToConnect: points.slice(0, 2),
        path: ["a", "b"],
        minTraceClearance: 0.8,
      },
      {
        name: "pin",
        source_trace_id: "pin",
        pointsToConnect: [points[3]!],
        minTraceClearance: 0.5,
      },
    ],
  }
  const solver = new NetToPointPairsSolver(srj, {}, new ConnectivityMap({}))
  solver.solve()
  const rules = solver.newConnections.map((pair) => ({
    points: pair.pointsToConnect.map((point) => point.pointId).sort(),
    gap: pair.minTraceClearance,
    source: pair.source_trace_id,
  }))
  expect(rules).toHaveLength(3)
  expect(rules).toContainEqual({ points: ["a", "b"], gap: 0.8, source: "path" })
  expect(rules).toContainEqual({
    points: ["b", "c"],
    gap: 0.2,
    source: undefined,
  })
  expect(rules).toContainEqual({ points: ["c", "d"], gap: 0.5, source: "pin" })
})
