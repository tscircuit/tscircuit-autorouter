import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { createBlockedHopBoard } from "../fixtures/createBlockedHopBoard"

test.failing("a route changes layers in the plated hole of a pad, also when the hole is off centre", (): void => {
  const padCenter = { x: -0.6, y: -1.5 }
  for (const [offsetX, offsetY] of [
    [0, 0],
    [0.1, 0],
    [0, -0.1],
  ] as const) {
    const srj = createBlockedHopBoard((point) => point)
    const hole = { x: padCenter.x + offsetX, y: padCenter.y + offsetY }
    srj.obstacles.push({
      type: "rect",
      shape: "circle",
      center: hole,
      width: 0.4,
      height: 0.4,
      layers: ["top", "inner1", "inner2", "bottom"],
      connectedTo: ["gnd"],
    })
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.solved).toBeTrue()
    // A new hole in the centre would cut into the one that is already there.
    expect(solver.viaInPadTerminalSolver!.viaInPadTerminals).toEqual([])

    const routePoints = solver
      .getOutputSimplifiedPcbTraces()
      .flatMap((trace) => trace.route)
    expect(
      routePoints.filter(
        (point) =>
          point.route_type === "via" &&
          Math.hypot(point.x - padCenter.x, point.y - padCenter.y) < 0.3,
      ),
    ).toEqual([])
    const platedLayerChanges = routePoints.filter(
      (point) => point.route_type === "through_obstacle",
    )
    expect(platedLayerChanges).toHaveLength(1)
    for (const { start, end } of platedLayerChanges) {
      expect(Math.hypot(start.x - hole.x, start.y - hole.y)).toBeLessThan(0.2)
      expect(Math.hypot(end.x - hole.x, end.y - hole.y)).toBeLessThan(0.2)
    }
  }
})
