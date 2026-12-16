import { expect, test } from "bun:test"
import { hasLocalThroughViaEscapes } from "@tscircuit/bga-escape-routing-solver"
import { getBgaEscapeRoutingInput } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"
import { getMstHubSurfaceBoard } from "tests/fixtures/mst-hub-surface-board"

test("wide MST channels retain through-via plans without enabling blocked surface starts", (): void => {
  const board = getMstHubSurfaceBoard()
  board.inputSrj.minTraceWidth = 0.05
  const original = structuredClone(board)
  expect(getBgaEscapeRoutingInput(board)).toBeUndefined()
  expect(board).toEqual(original)
  const withDrillSpace = structuredClone(board)
  withDrillSpace.inputSrj.obstacles.pop()
  const qualified = getBgaEscapeRoutingInput(withDrillSpace)
  expect(qualified).toBeDefined()
  if (!qualified) throw new Error("Expected a qualified through-via plan")
  expect(hasLocalThroughViaEscapes(qualified)).toBe(true)
})
