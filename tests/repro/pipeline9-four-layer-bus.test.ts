import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver, type SimpleRouteJson } from "lib"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import issue4364 from "./assets/issue-4364-four-layer-bus.srj.json"

test("four crossed bus traces use only the board's outer layers", (): void => {
  // Captured from the board in #4364 with @tscircuit/core 0.0.2561.
  const input = structuredClone(issue4364) as SimpleRouteJson
  expect(input.layerCount).toBe(4)
  const bus = input.buses![0]!
  expect(bus.connectionNames).toHaveLength(4)
  expect(bus.allowedLayers).toEqual(["top", "bottom"])

  const solver = new AutoroutingPipelineSolver(input, { cacheProvider: null })
  solver.solve()
  expect(solver.solved).toBe(true)
  const traces = solver.getOutputSimplifiedPcbTraces()
  expect(traces).toHaveLength(4)
  for (const trace of traces) {
    const wireLayers = trace.route.flatMap((point, i): string[] => {
      const next = trace.route[i + 1]
      if (point.route_type !== "wire" || next?.route_type !== "wire") return []
      if (
        point.layer !== next.layer ||
        Math.hypot(point.x - next.x, point.y - next.y) <= 1e-6
      )
        return []
      return [point.layer]
    })
    expect(wireLayers.length).toBeGreaterThan(0)
    expect(
      wireLayers.every((layer) => bus.allowedLayers!.includes(layer)),
    ).toBe(true)
  }
  expect(
    evaluateRelaxedDrc({
      inputSrj: input,
      srjWithPointPairs: solver.srjWithPointPairs!,
      routedTraces: traces,
    }).errors,
  ).toEqual([])
})
