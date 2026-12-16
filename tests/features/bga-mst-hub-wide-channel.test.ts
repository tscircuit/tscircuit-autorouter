import { expect, test } from "bun:test"
import { getBgaEscapeRoutingInput } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"
import { getMstHubSurfaceBoard } from "tests/fixtures/mst-hub-surface-board"

test("an MST hub alone does not qualify a wide channel for BGA routing", (): void => {
  const board = getMstHubSurfaceBoard()
  board.inputSrj.minTraceWidth = 0.05
  const original = structuredClone(board)
  expect(getBgaEscapeRoutingInput(board)).toBeUndefined()
  expect(board).toEqual(original)
})
