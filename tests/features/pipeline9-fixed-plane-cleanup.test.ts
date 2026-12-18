import { expect, test } from "bun:test"
import { OddAngleFinder } from "@tscircuit/pcb-trace-linter/srj"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { Pipeline9EffortCleanupSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9EffortCleanupSolver"
import { getSvgFromGraphicsObject } from "graphics-debug"
import { convertSrjToGraphicsObject } from "lib/utils/convertSrjToGraphicsObject"
import type { SimpleRouteJson } from "lib/types"
import { convertHdRoutesToSimplifiedPcbTraces } from "lib/utils/convertHdRoutesToSimplifiedPcbTraces"

test(
  "post-repair cleanup keeps plane prefixes fixed while removing long odd-angle wires",
  async (): Promise<void> => {
    // Board-world millimetres, +X right and +Y up; a supplied ground drop ends
    // on an ideal plane and is not a new terminal request for the signal phase.
    const input: SimpleRouteJson = {
      layerCount: 4,
      minTraceWidth: 0.1,
      minTraceToPadEdgeClearance: 0.1,
      bounds: { minX: -4, maxX: 10, minY: -4, maxY: 5 },
      obstacles: [],
      connections: [
        {
          name: "signal",
          pointsToConnect: [
            {
              x: 0,
              y: 0,
              layer: "top",
              pointId: "start",
              pcb_port_id: "start",
            },
            {
              x: 8,
              y: 2,
              layer: "top",
              pointId: "end",
              pcb_port_id: "end",
            },
          ],
        },
      ],
      traces: [
        {
          type: "pcb_trace",
          pcb_trace_id: "ground_drop",
          connection_name: "ground",
          isFixed: true,
          route: [
            { route_type: "wire", x: -2, y: -2, layer: "top", width: 0.1 },
            { route_type: "wire", x: -2, y: -1.5, layer: "top", width: 0.1 },
            {
              route_type: "via",
              x: -2,
              y: -1.5,
              from_layer: "top",
              to_layer: "inner1",
              via_diameter: 0.3,
              via_hole_diameter: 0.15,
            },
            { route_type: "wire", x: -2, y: -1.5, layer: "inner1", width: 0.1 },
          ],
        },
      ],
    }
    const original = structuredClone(input)
    const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
      cacheProvider: null,
    })
    pipeline.solve()
    expect(pipeline.solved).toBe(true)
    const params = pipeline.effortCleanupSolver!.params
    const routed = params.config.hdRoutes[0]!
    const chord = {
      ...routed,
      route: [routed.route[0]!, routed.route.at(-1)!],
      vias: [],
    }
    expect(params.isValid([chord])).toBe(true)
    const cleanup = new Pipeline9EffortCleanupSolver({
      ...params,
      effort: 1,
      config: { ...params.config, hdRoutes: [chord] },
    })
    cleanup.solve()
    expect(cleanup.solved).toBe(true)
    const routes = cleanup.getOutput()
    expect(routes[0]!.route[0]).toEqual(chord.route[0])
    expect(routes[0]!.route.at(-1)).toEqual(chord.route.at(-1))
    expect(params.isValid(routes)).toBe(true)
    const traces = convertHdRoutesToSimplifiedPcbTraces({
      connections: pipeline.netToPointPairsSolver!.newConnections,
      originalConnections: input.connections,
      hdRoutes: routes,
      layerCount: input.layerCount,
      obstacles: input.obstacles,
      defaultViaHoleDiameter: pipeline.viaHoleDiameter,
      connMap: pipeline.connMap,
    })
    const lint = new OddAngleFinder({
      srj: {
        bounds: input.bounds,
        layerCount: input.layerCount,
        minTraceWidth: input.minTraceWidth,
        obstacles: [],
        connections: [],
        traces,
      },
      minSegmentLength: 5,
      angleToleranceDegrees: 4,
    })
    lint.solve()
    expect(lint.getOutput()).toEqual([])
    const rejected = new Pipeline9EffortCleanupSolver({
      ...params,
      effort: 1,
      config: { ...params.config, hdRoutes: [chord] },
      isValid: () => false,
    })
    rejected.solve()
    expect(rejected.getOutput()).toEqual([chord])
    expect(input).toEqual(original)
    expect(pipeline.getUpdatedPreloadedTraces()).toEqual(original.traces!)
    const graphics = convertSrjToGraphicsObject({
      ...input,
      traces: [...input.traces!, ...traces],
    })
    await expect(
      getSvgFromGraphicsObject(
        { ...graphics, title: "Conventional signal cleanup beside an immutable plane drop" },
        { backgroundColor: "white" },
      ),
    ).toMatchSvgSnapshot(import.meta.path)
  },
)
