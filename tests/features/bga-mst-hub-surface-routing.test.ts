import { expect, test } from "bun:test"
import { BgaEscapeRoutingSolver } from "@tscircuit/bga-escape-routing-solver"
import { getBgaEscapeRoutingInput } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"
import { getBgaEscapeHdRoutes } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeHdRoutes"
import { getMstHubSurfaceBoard } from "tests/fixtures/mst-hub-surface-board"

test("an MST hub can route on the surface without a separate through-via escape", (): void => {
  const board = getMstHubSurfaceBoard()
  const original = structuredClone(board)
  const input = getBgaEscapeRoutingInput(board)
  expect(input).toBeDefined()
  if (!input)
    throw new Error("Expected a qualified native surface routing request")
  const solver = new BgaEscapeRoutingSolver(input)
  solver.solve()
  expect(solver.solved).toBeTrue()
  expect(solver.getOutput()).toHaveLength(2)
  expect(
    solver
      .getOutput()
      .flatMap((trace) =>
        trace.route.filter((point) => point.route_type === "via"),
      ),
  ).toHaveLength(0)
  expect(
    getBgaEscapeHdRoutes({
      inputSrj: board.inputSrj,
      pointPairs: board.pointPairs!,
      traces: solver.getOutput(),
    }),
  ).toHaveLength(2)
  expect(board).toEqual(original)
})
