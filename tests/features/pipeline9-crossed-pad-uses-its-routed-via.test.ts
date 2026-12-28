import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { createBlockedHopBoard } from "../fixtures/createBlockedHopBoard"

test.failing("a route changes layers in the via that an earlier phase drilled into a pad", (): void => {
  const padCenter = { x: -0.6, y: -1.5 }
  for (const [offsetX, offsetY] of [
    [0, 0],
    [0.1, 0],
    [0, -0.1],
  ] as const) {
    const srj = createBlockedHopBoard((point) => point)
    const existingVia = {
      x: padCenter.x + offsetX,
      y: padCenter.y + offsetY,
      // Larger than the vias of this phase, which are 0.35 and 0.15 mm wide.
      via_diameter: 0.4,
      via_hole_diameter: 0.2,
    }
    const { x, y } = existingVia
    srj.traces!.push({
      type: "pcb_trace",
      pcb_trace_id: "earlier",
      connection_name: "gnd",
      isFixed: true,
      route: [
        { route_type: "wire", ...padCenter, width: 0.1, layer: "top" },
        { route_type: "wire", x, y, width: 0.1, layer: "top" },
        {
          route_type: "via",
          ...existingVia,
          from_layer: "top",
          to_layer: "bottom",
        },
      ],
    })
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.solved).toBeTrue()

    const routePoints = solver
      .getOutputSimplifiedPcbTraces()
      .flatMap((trace) => trace.route)
    expect(
      routePoints.filter((point) => point.route_type === "through_obstacle"),
    ).toEqual([])
    const viasInPad = routePoints.filter(
      (point) =>
        point.route_type === "via" &&
        Math.hypot(point.x - padCenter.x, point.y - padCenter.y) < 0.3,
    )
    // The same place and size, so both traces share one physical hole.
    expect(viasInPad).toHaveLength(1)
    expect(viasInPad[0]).toMatchObject(existingVia)
  }
})
