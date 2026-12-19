import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib"
import { evaluateRelaxedDrc } from "lib/testing/evaluate-relaxed-drc"
import type { SimpleRouteJson } from "lib/types"

test("Pipeline9 can reject a solved route and identify both sides of a clearance violation", (): void => {
  // The top-layer endpoints leave 0.12 mm between two 0.2 mm wires.
  const inputSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.2,
    minTraceToPadEdgeClearance: 0.32,
    bounds: { minX: -4, minY: -3, maxX: 4, maxY: 3 },
    obstacles: [],
    connections: [0, 0.32].map((y, index) => ({
      name: `row_${index}`,
      pointsToConnect: [
        { x: -2, y, layer: "top" },
        { x: 2, y, layer: "top" },
      ],
    })),
  }

  const permissive = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(inputSrj),
  )

  permissive.solve()
  expect(permissive.solved).toBe(true)

  if (!permissive.srjWithPointPairs) {
    throw new Error("Expected routed point pairs")
  }

  const { errorsWithCenters } = evaluateRelaxedDrc({
    inputSrj,
    srjWithPointPairs: permissive.srjWithPointPairs,
    routedTraces: permissive.getOutputSimplifiedPcbTraces(),
    drcOptions: {
      traceClearance: inputSrj.minTraceToPadEdgeClearance,
      includeTraceContinuity: false,
    },
  })

  expect(errorsWithCenters).toHaveLength(1)
  expect(errorsWithCenters[0].type).toBe("pcb_trace_error")

  const strict = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(inputSrj),
    { failOnClearanceViolation: true },
  )

  strict.solve()
  expect(strict.solved).toBe(false)
  expect(strict.failed).toBe(true)
  expect(strict.error).toContain("row_0")
  expect(strict.error).toContain("row_1")
  expect(strict.clearanceViolations).toHaveLength(1)
  expect(strict.clearanceViolations[0].connectionNames).toEqual([
    "row_0",
    "row_1",
  ])
  expect(strict.clearanceViolations[0].center).toEqual(
    errorsWithCenters[0].center,
  )
  expect(() => strict.getOutputSimplifiedPcbTraces()).toThrow()
  expect(() => strict.getOutputSimpleRouteJson()).toThrow()

  const spaced = structuredClone(inputSrj)

  for (const point of spaced.connections[1].pointsToConnect) {
    point.y = 1
  }

  const clear = new AutoroutingPipelineSolver9_PreloadedTraceGraph(spaced, {
    failOnClearanceViolation: true,
  })

  clear.solve()
  expect(clear.solved).toBe(true)
  expect(clear.clearanceViolations).toEqual([])
  expect(clear.getOutputSimplifiedPcbTraces()).toHaveLength(2)
})
