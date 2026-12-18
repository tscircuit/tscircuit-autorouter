import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib"
import {
  getOrderedUsbLaneLengths,
  orderedUsbPair,
} from "../fixtures/ordered-usb-pair"

test("explicit bus skew excludes the local tap sharing a path's root", () => {
  const input = structuredClone(orderedUsbPair)
  const { connectionNames, lengthTolerance } = input.differentialPairs![0]!
  delete input.differentialPairs
  input.buses = [
    { busId: "USB", connectionNames, maxLengthSkew: lengthTolerance },
  ]
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solveUntilPhase("lengthMatchingPostProcessingSolver")
  const connections = solver.netToPointPairsSolver!.newConnections
  const before = getOrderedUsbLaneLengths(
    solver._getOutputHdRoutes(),
    connections,
  )
  expect(before.skew).toBeGreaterThan(lengthTolerance)
  expect(before.tap).toBeGreaterThan(lengthTolerance)
  solver.solve()
  expect(solver.solved).toBe(true)
  const after = getOrderedUsbLaneLengths(
    solver._getOutputHdRoutes(),
    connections,
  )
  expect(after.skew).toBeLessThanOrEqual(lengthTolerance)
  expect(after.tap).toBe(before.tap)
})
