import { expect, test } from "bun:test"
import { getBgaEscapeRoutingInput } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeRoutingInput"
import { getMstHubSurfaceBoard } from "tests/fixtures/mst-hub-surface-board"

test("surface qualification still rejects a terminal owned by two original requests", (): void => {
  const board = getMstHubSurfaceBoard()
  const points = board.inputSrj.connections[0]!.pointsToConnect
  board.inputSrj.connections = [
    { name: "left", pointsToConnect: [points[0]!, points[1]!] },
    { name: "right", pointsToConnect: [points[0]!, points[2]!] },
  ]
  board.pointPairs = structuredClone(board.inputSrj.connections)
  expect(getBgaEscapeRoutingInput(board)).toBeUndefined()
})
