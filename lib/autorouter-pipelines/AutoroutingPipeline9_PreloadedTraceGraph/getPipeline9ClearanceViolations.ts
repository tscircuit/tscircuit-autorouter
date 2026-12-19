import type { SimpleRouteJson, SimplifiedPcbTraces } from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getDrcErrorTraceIds } from "lib/utils/getDrcErrorTraceIds"
import { getRepairCenter } from "./applyPipeline9RegionalB01Repairs"
import { createPipeline9AutoroutingDrcEvaluator } from "./createPipeline9AutoroutingDrcEvaluator"
import { filterPipeline9DrcErrorsAgainstBaseline } from "./filterPipeline9DrcErrorsAgainstBaseline"
import { hasImmutableCopper } from "./hasImmutableCopper"
import { addAutoroutingViaTraceIds } from "./Pipeline9JointDrcRepairSolver"
import type { Pipeline9DrcError } from "./pipeline9JointDrcRepairUtils"

export interface Pipeline9ClearanceViolation {
  connectionNames: string[]
  center: { x: number; y: number } | undefined
  message: string
}

/** Check the final copper, including power expansion and terminal vias. */
export function getPipeline9ClearanceViolations(
  inputSrj: SimpleRouteJson,
  srjWithPointPairs: SimpleRouteJson,
  routedTraces: SimplifiedPcbTraces,
): Pipeline9ClearanceViolation[] {
  const evaluate = createPipeline9AutoroutingDrcEvaluator({
    inputSrj,
    srjWithPointPairs,
    includeBoardClearance: true,
    clearanceTolerance: hasImmutableCopper(inputSrj) ? 1e-8 : undefined,
    drcOptions: {
      includeTraceContinuity: false,
      traceClearance:
        inputSrj.minTraceToPadEdgeClearance ??
        inputSrj.defaultObstacleMargin ??
        RELAXED_DRC_OPTIONS.traceClearance,
      viaClearance: inputSrj.minViaHoleEdgeToViaHoleEdgeClearance,
    },
  })

  const nameById = new Map(
    routedTraces.map((trace) => [trace.pcb_trace_id, trace.connection_name]),
  )

  // Via IDs are assigned during conversion. Resolve their trace owners before
  // comparing the routed board with the supplied copper.
  function check(traces: SimplifiedPcbTraces): Pipeline9DrcError[] {
    const { circuitJson, errorsWithCenters } = evaluate(traces)

    const evaluatedTraceIds = new Set(
      circuitJson.flatMap((element) =>
        element.type === "pcb_trace" ? [element.pcb_trace_id] : [],
      ),
    )

    return addAutoroutingViaTraceIds({
      errors: errorsWithCenters,
      circuitJson,
      evaluatedTraceIds,
    })
  }

  const errors = check(routedTraces)

  if (errors.length === 0) return []

  const violations = filterPipeline9DrcErrorsAgainstBaseline({
    errors,
    baselineErrors: inputSrj.traces?.length ? check([]) : [],
  })

  return violations.map((error) => {
    const names = new Set<string>()

    for (const id of getDrcErrorTraceIds(error)) {
      const name = nameById.get(id)

      if (name !== undefined) names.add(name)
    }

    return {
      connectionNames: [...names].sort(),
      center: getRepairCenter(error, inputSrj),
      message: String(error.message),
    }
  })
}
