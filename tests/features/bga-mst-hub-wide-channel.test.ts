import { expect, test } from "bun:test"
import { getBgaEscapeRoutingInput } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"
import { getMstHubSurfaceBoard } from "tests/fixtures/mst-hub-surface-board"

test("wide MST hubs do not qualify BGA routing", (): void => {
  const board = getMstHubSurfaceBoard()
  board.inputSrj.minTraceWidth = 0.05
  const original = structuredClone(board)
  expect(getBgaEscapeRoutingInput(board)).toBeUndefined()
  expect(board).toEqual(original)
  const withDrillSpace = structuredClone(board)
  withDrillSpace.inputSrj.obstacles.pop()
  expect(getBgaEscapeRoutingInput(withDrillSpace)).toBeUndefined()
  expect(withDrillSpace.inputSrj.connections).toEqual(
    board.inputSrj.connections,
  )
})
