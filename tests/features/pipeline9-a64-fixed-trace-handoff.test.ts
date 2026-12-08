import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { SimpleRouteJson } from "lib/types"

test("A64 names the signals its saved data copper walls in", () => {
  const fixture = readFileSync(
    new URL("../fixtures/a64-fixed-trace-handoff.srj.json.gz", import.meta.url),
  )
  const input: SimpleRouteJson = JSON.parse(
    gunzipSync(new Uint8Array(fixture)).toString(),
  )
  input.traces = input.traces!.map((trace) => ({ ...trace, isFixed: true }))
  const before = structuredClone(input)
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  while (!solver.failed && !solver.portPointPathingSolver?.solved) {
    solver.step()
  }

  // Saved data copper surrounds these BGA pads on the top layer closer than
  // the board clearance lets a trace pass, and leaves no via site.
  expect(solver.failed).toBeTrue()
  expect(solver.error).toContain("Static reachability precheck failed")
  for (const net of ["source_net_61", "source_net_68", "source_net_69"]) {
    expect(solver.error).toContain(net)
  }
  expect(input).toEqual(before)

  const displacedCrossings = solver
    .preloadedTraceGraphSolver!.getOutput()
    .flatMap((segment) =>
      segment.portPoints.flatMap((port) =>
        (port._preloadedTracePortAssignments ?? []).filter(
          (assignment) =>
            assignment.isFixed &&
            Math.hypot(
              port.x - assignment.tracePoint.x,
              port.y - assignment.tracePoint.y,
            ) > 1e-6,
        ),
      ),
    )
  expect(displacedCrossings).toEqual([])
})
