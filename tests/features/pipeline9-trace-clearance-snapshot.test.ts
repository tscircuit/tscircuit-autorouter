import { expect, test } from "bun:test"
import { getSvgFromGraphicsObject } from "graphics-debug"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { convertSrjToGraphicsObject } from "lib/utils/convertSrjToGraphicsObject"
import { minimumWireGap } from "../fixtures/minimumWireGap"

test("Pipeline 9 routes a signal beside a fixed high-voltage trace", async () => {
  const width = 0.2
  const ends = [
    { x: -1, y: 0 },
    { x: 1, y: 0 },
  ]
  const fixed: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "fixed",
    connection_name: "HV",
    isFixed: true,
    route: ends.map((point) => ({
      ...point,
      route_type: "wire",
      layer: "top",
      width,
    })),
  }
  const hv = { ...fixed, minTraceClearance: 0.5 }
  const input: SimpleRouteJson = {
    layerCount: 1,
    minTraceWidth: width,
    minTraceToPadEdgeClearance: 0.1,
    bounds: { minX: -7, minY: -4, maxX: 7, maxY: 4 },
    traces: [hv],
    obstacles: [],
    connections: [
      {
        name: "Signal",
        pointsToConnect: [
          { x: -5, y: 0.4, layer: "top", pointId: "s1" },
          { x: 5, y: 0.4, layer: "top", pointId: "s2" },
        ],
      },
    ],
  }

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.error).toBeFalsy()
  expect(solver.solved).toBe(true)
  const output = solver.getOutputSimpleRouteJson()
  const traces = output.traces!
  expect(traces).toHaveLength(2)
  expect(traces.find((t) => t.isFixed)!.route).toEqual(fixed.route)
  const gap = minimumWireGap(traces[0]!, traces[1]!)
  // Reproduction. The board minimum passes while the HV requirement is missed.
  expect(gap).toBeCloseTo(0.2, 6)
  expect(gap).toBeLessThan(hv.minTraceClearance)

  const { lines } = convertSrjToGraphicsObject(output)
  const svg = getSvgFromGraphicsObject(
    {
      lines,
      texts: [
        {
          x: 0,
          y: 1.6,
          text: `${gap.toFixed(3)} mm gap (${hv.minTraceClearance} mm required)`,
          fontSize: 0.32,
        },
        { x: -4.2, y: 0.8, text: "Signal", fontSize: 0.25 },
        { x: 0, y: -0.4, text: "Fixed HV", fontSize: 0.25 },
      ],
    },
    { backgroundColor: "white", svgWidth: 1000, svgHeight: 440 },
  )
  await expect(svg).toMatchSvgSnapshot(import.meta.path)
})
