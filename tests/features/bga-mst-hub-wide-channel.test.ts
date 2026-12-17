import { expect, test } from "bun:test"
import { getBgaEscapeRoutingInput } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"
import { getMstHubSurfaceBoard } from "tests/fixtures/mst-hub-surface-board"

test("a wide MST hub qualifies only with a BGA pad and drill access", (): void => {
  const board = getMstHubSurfaceBoard()
  board.inputSrj.minTraceWidth = 0.05
  const original = structuredClone(board)
  expect(getBgaEscapeRoutingInput(board)).toBeUndefined()
  expect(board).toEqual(original)
  const withDrillSpace = structuredClone(board)
  withDrillSpace.inputSrj.obstacles.pop()
  expect(getBgaEscapeRoutingInput(withDrillSpace)?.board.connections).toEqual(
    board.inputSrj.connections,
  )

  const hubPad = withDrillSpace.inputSrj.obstacles.find((pad) =>
    pad.connectedTo.includes("pad_0"),
  )!
  hubPad.componentId = "connector"
  expect(getBgaEscapeRoutingInput(withDrillSpace)).toBeUndefined()
  expect(withDrillSpace.inputSrj.connections).toEqual(
    board.inputSrj.connections,
  )
})
