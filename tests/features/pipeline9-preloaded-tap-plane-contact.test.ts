import { expect, test } from "bun:test"
import { createPipeline9AutoroutingDrcEvaluator } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createPipeline9AutoroutingDrcEvaluator"
import { preloadedTap } from "tests/fixtures/preloaded-tap"

test("a plane drop needs copper belonging to its net under the via on the terminal layer", () => {
  const board = preloadedTap()
  const drop = board.traces![0]!
  drop.route.pop()
  board.connections = []
  delete drop.connectsTo
  const pour = {
    type: "rect" as const,
    center: { x: 0, y: 0 },
    width: 1,
    height: 1,
    layers: ["bottom"],
    connectedTo: ["routed_path"],
    isCopperPour: true,
  }
  board.obstacles.push(pour)

  function isOpen(): boolean {
    const evaluate = createPipeline9AutoroutingDrcEvaluator({
      inputSrj: board,
      srjWithPointPairs: board,
    })
    return evaluate([]).errors.some(
      (error) => error.pcb_trace_error_id === "disconnected_endpoint_lane_end",
    )
  }

  expect(isOpen()).toBe(false)
  drop.isFixed = false
  expect(isOpen()).toBe(true)
  drop.isFixed = true
  pour.layers = ["inner1"]
  expect(isOpen()).toBe(true)
  pour.layers = ["bottom"]
  pour.connectedTo = ["other"]
  expect(isOpen()).toBe(true)
  pour.connectedTo = ["routed_path"]
  pour.center.x = 2
  expect(isOpen()).toBe(true)
})
