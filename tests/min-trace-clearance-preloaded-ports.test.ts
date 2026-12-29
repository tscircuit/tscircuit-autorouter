import { expect, test } from "bun:test"
import { withPreloadedTraceClearances } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/withPreloadedTraceClearances"
import type { SimpleRouteJson } from "lib/types"

test("saved copper respects path order, terminal rules and stronger existing gaps", () => {
  const points = ["a", "b", "c", "d"].map((pointId, x) => ({
    x,
    y: 0,
    layer: "top",
    pointId,
  }))
  const pairs = [[1, 0], [1, 2], [0, 2], [3, 2]] as const
  const input: SimpleRouteJson = {
    minTraceWidth: 0.1,
    layerCount: 1,
    bounds: { minX: -1, maxX: 4, minY: -2, maxY: 2 },
    obstacles: [],
    connections: [
      { name: "net", pointsToConnect: points, minTraceClearance: 0.2 },
      {
        name: "path",
        path: ["a", "b", "c"],
        pointsToConnect: points.slice(0, 3),
        minTraceClearance: 0.5,
      },
      { name: "pin", pointsToConnect: [points[3]!], minTraceClearance: 0.3 },
    ],
    traces: pairs.map(([i, j], index) => ({
      type: "pcb_trace",
      pcb_trace_id: String(index),
      connection_name: "net",
      connectsTo: [points[i]!.pointId, points[j]!.pointId],
      isFixed: true,
      minTraceClearance: index === 0 ? 0.7 : undefined,
      route: [points[i]!, points[j]!].map((point) => ({
        ...point,
        route_type: "wire",
        width: 0.1,
      })),
    })),
  }
  const output = withPreloadedTraceClearances(input)
  expect(output.traces!.map((t) => t.minTraceClearance)).toEqual([0.7, 0.5, 0.2, 0.3])
  expect(input.traces![1]!.minTraceClearance).toBeUndefined()
  expect(output.traces!.map((t) => t.route)).toEqual(input.traces!.map((t) => t.route))
})
