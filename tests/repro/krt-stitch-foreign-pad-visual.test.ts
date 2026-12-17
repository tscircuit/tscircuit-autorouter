import { expect, test } from "bun:test"
import { convertCircuitJsonToPcbSvg } from "circuit-to-svg"
import { getDrcErrors } from "lib/testing/getDrcErrors"
import { KrtAutoroutingPipelineSolver } from "lib/testing/KrtAutoroutingPipelineSolver"
import {
  convertToCircuitJson,
  createPcbBoardElement,
} from "lib/utils/convertToCircuitJson"
import { krtForeignPadSrj } from "../fixtures/krtForeignPadSrj"
import "../fixtures/svg-matcher"

test("shows the foreign pad in the legacy short-stitch repro", async () => {
  const solver = new KrtAutoroutingPipelineSolver(krtForeignPadSrj, {
    krtOptions: { clearance: 0.1 },
  })
  try {
    solver.solve()
  } catch (error) {
    if (
      !(
        error instanceof Error && error.message.startsWith("Unsafe KRT stitch:")
      )
    ) {
      throw error
    }
  }

  const traces = solver.solved ? solver.getOutputSimplifiedPcbTraces() : []
  const circuitJson = convertToCircuitJson(krtForeignPadSrj, traces)
  const { errors } = getDrcErrors(circuitJson, {
    traceClearance: 0.1,
    includeTraceContinuity: false,
  })
  const board = createPcbBoardElement({
    ...krtForeignPadSrj,
    bounds: { minX: -0.12, maxX: 0.4, minY: -0.15, maxY: 0.15 },
  })
  const svg = convertCircuitJsonToPcbSvg([board, ...circuitJson, ...errors], {
    width: 520,
    height: 300,
    backgroundColor: "white",
    shouldDrawErrors: true,
    drawPaddingOutsideBoard: false,
    includeVersion: false,
  })
  await expect(svg).toMatchSvgSnapshot(import.meta.path, { tolerance: 0 })
})
