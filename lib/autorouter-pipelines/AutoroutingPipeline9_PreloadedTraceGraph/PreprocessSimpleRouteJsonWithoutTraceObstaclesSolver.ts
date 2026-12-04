import { getSrjWithFixedViaHandoffLayers } from "./getSrjWithFixedViaHandoffLayers"
import { getFixedCopperObstacles } from "./getFixedCopperObstacles"
import type { SimpleRouteJson } from "lib/types"
import { addApproximatingRectsToSrj } from "lib/utils/addApproximatingRectsToSrj"
import { createSrjWithBoardValidObstacleLayers } from "lib/utils/create-srj-with-board-valid-obstacle-layers"
import { filterObstaclesOutsideBoard } from "lib/utils/filterObstaclesOutsideBoard"
import { getConnectionPointOutsideBoundsError } from "lib/utils/getConnectionPointOutsideBoundsError"
import { getDifferentialPairConstraintError } from "lib/utils/getDifferentialPairConstraintError"
import { PreprocessSimpleRouteJsonSolver } from "../AutoroutingPipeline4_TinyHypergraph/PreprocessSimpleRouteJsonSolver"

/**
 * Runs Pipeline7 preprocessing without turning existing traces into obstacle
 * rectangles. The traces remain available for Pipeline9's hypergraph preload.
 */
export class PreprocessSimpleRouteJsonWithoutTraceObstaclesSolver extends PreprocessSimpleRouteJsonSolver {
  override _step(): void {
    this.error = getDifferentialPairConstraintError(this.inputSrj)
    if (this.error) {
      this.failed = true
      return
    }
    this.error = getConnectionPointOutsideBoundsError(this.inputSrj)
    if (this.error) {
      this.failed = true
      return
    }
    const { traces, ...inputSrjWithoutTraces } = this.inputSrj
    const srjWithBoardValidObstacleLayers =
      createSrjWithBoardValidObstacleLayers({
        ...inputSrjWithoutTraces,
        obstacles: [
          ...inputSrjWithoutTraces.obstacles,
          ...getFixedCopperObstacles(this.inputSrj),
        ],
      } as SimpleRouteJson)
    const srjWithApproximatingRects = addApproximatingRectsToSrj(
      filterObstaclesOutsideBoard(srjWithBoardValidObstacleLayers),
    )
    const outputSrj = createSrjWithBoardValidObstacleLayers(
      srjWithApproximatingRects,
    )

    this.error = getConnectionPointOutsideBoundsError(outputSrj)
    if (this.error) {
      this.failed = true
      return
    }

    this.outputSrj = getSrjWithFixedViaHandoffLayers(
      traces === undefined ? outputSrj : { ...outputSrj, traces },
    )
    this.solved = true
  }
}
