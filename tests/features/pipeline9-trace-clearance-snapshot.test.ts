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

  const graphics = convertSrjToGraphicsObject(output)
  // Show the edge clearance around the fixed wire, including its round ends.
  const radius = width / 2 + hv.minTraceClearance
  const fill = "#ff00001a"
  const svg = getSvgFromGraphicsObject(
    {
      ...graphics,
      circles: ends.map((center) => ({ center, radius, fill, stroke: "none" })),
      lines: [
        { points: ends, strokeWidth: 2 * radius, strokeColor: fill },
        ...graphics.lines,
      ],
      texts: [
        {
          x: 0,
          y: 1.7,
          text: `HV clearance  ·  ${hv.minTraceClearance.toFixed(3)} mm required`,
          fontSize: 0.3,
        },
        {
          x: 0,
          y: -3.2,
          text: `Measured edge gap  ·  ${gap.toFixed(3)} mm`,
          fontSize: 0.28,
          color: gap < hv.minTraceClearance ? "#b42318" : "#027a48",
        },
        { x: 0, y: -0.38, text: "HV (fixed)", fontSize: 0.22 },
        { x: -4.2, y: 0.8, text: "Signal", fontSize: 0.22 },
      ],
    },
    { backgroundColor: "white", svgWidth: 1000, svgHeight: 550 },
  )
  await expect(svg).toMatchSvgSnapshot(import.meta.path)
})
