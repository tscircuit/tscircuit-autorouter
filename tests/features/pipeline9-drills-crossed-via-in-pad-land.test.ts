import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import {
  type Turn,
  createBlockedHopBoard,
} from "../fixtures/createBlockedHopBoard"

test.failing("a route that changes layers inside a pad it passes through gets a drilled via there", (): void => {
  const turns: Turn[] = [
    ({ x, y }) => ({ x, y }),
    ({ x, y }) => ({ x: -y, y: x }),
    ({ x, y }) => ({ x: -x, y: -y }),
    ({ x, y }) => ({ x: y, y: -x }),
  ]
  for (const turn of turns) {
    const srj = createBlockedHopBoard(turn)
    const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(srj, {
      cacheProvider: null,
    })
    solver.solve()
    expect(solver.solved).toBeTrue()

    const routePoints = solver
      .getOutputSimplifiedPcbTraces()
      .flatMap((trace) => trace.route)
    // The board has no plated copper, so no layer change can do without a via.
    expect(
      routePoints.filter((point) => point.route_type === "through_obstacle"),
    ).toEqual([])
    const detour = turn({ x: -0.6, y: -1.5 })
    const detourVias = routePoints.filter(
      (point) =>
        point.route_type === "via" &&
        Math.hypot(point.x - detour.x, point.y - detour.y) < 1e-6,
    )
    expect(detourVias).toHaveLength(1)
    expect(detourVias[0]).toMatchObject({
      via_diameter: 0.35,
      via_hole_diameter: 0.15,
    })
  }
})
