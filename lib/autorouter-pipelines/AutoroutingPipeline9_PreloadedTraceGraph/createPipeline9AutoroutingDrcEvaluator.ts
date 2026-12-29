import type { AnyCircuitElement } from "circuit-json"
import {
  type CircuitJsonConnectivityMaps,
  convertToCircuitJson,
  createPcbBoardElement,
} from "lib/utils/convertToCircuitJson"
import type {
  GetDrcErrorsOptions,
  SimpleRouteJson,
  SimplifiedPcbTrace,
} from "lib/types"
import { createDrcConnectivityMap } from "lib/utils/createDrcConnectivityMap"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { annotateTraceEndpointPorts } from "lib/utils/autorouting-drc/annotateTraceEndpointPorts"
import { checkBoardTraceClearance } from "lib/utils/autorouting-drc/checkBoardTraceClearance"
import { checkTraceContinuity } from "lib/utils/autorouting-drc/checkTraceContinuity"
import { checkViaPairClearance } from "lib/utils/autorouting-drc/checkViaPairClearance"
import { createTraceObstacleClearanceEvaluator } from "lib/utils/autorouting-drc/createTraceObstacleClearanceEvaluator"
import { createViaPadClearanceEvaluator } from "lib/utils/autorouting-drc/createViaPadClearanceEvaluator"
import { combinePreloadedAndRoutedTraces } from "lib/utils/combinePreloadedAndRoutedTraces"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { createPipeline9FixedCopperDrcEvaluator } from "./createPipeline9FixedCopperDrcEvaluator"

type DrcError = Record<string, unknown>
type EvaluationOptions = {
  includeTraceContinuity?: boolean
  onlyTraceClearance?: boolean
}

export type Pipeline9AutoroutingDrcResult = {
  circuitJson: AnyCircuitElement[]
  errors: DrcError[]
  errorsWithCenters: DrcError[]
  locationAwareErrors: DrcError[]
}

export type Pipeline9AutoroutingDrcEvaluator = ((
  routedTraces: SimplifiedPcbTrace[],
  options?: EvaluationOptions,
) => Pipeline9AutoroutingDrcResult) & {
  readonly evaluateFixedCopper: (traces: SimplifiedPcbTrace[]) => DrcError[]
}

/** Reuses static pad geometry while evaluating joint repair candidates. */
export const createPipeline9AutoroutingDrcEvaluator = ({
  inputSrj,
  srjWithPointPairs,
  drcOptions = {},
  includeTraceRules = true,
  includeBoardClearance = false,
  includeBoardClearanceMeasurements = false,
  includeMissingConnectionPorts = false,
  clearanceTolerance,
  connectivityMaps,
}: {
  inputSrj: SimpleRouteJson
  srjWithPointPairs: SimpleRouteJson
  drcOptions?: GetDrcErrorsOptions
  includeTraceRules?: boolean
  includeBoardClearance?: boolean
  includeBoardClearanceMeasurements?: boolean
  includeMissingConnectionPorts?: boolean
  clearanceTolerance?: number
  connectivityMaps?: CircuitJsonConnectivityMaps
}): Pipeline9AutoroutingDrcEvaluator => {
  const conversionOptions = {
    minTraceWidth: inputSrj.minTraceWidth,
    minViaDiameter: inputSrj.minViaDiameter,
    originalSrj: inputSrj,
    includeOriginalConnections: true,
    connectivityMaps,
  }
  const board = includeBoardClearance
    ? createPcbBoardElement({
        ...inputSrj,
        minBoardEdgeClearance: inputSrj.minBoardEdgeClearance ?? 0,
      })
    : undefined
  const representedPadObstacleIndexes = new Set<number>()
  const padClearances = includeTraceRules ? new Map<string, number>() : undefined
  const staticCircuitJson = convertToCircuitJson(srjWithPointPairs, [], {
    ...conversionOptions,
    representedPadObstacleIndexes,
    padClearances,
  })
  if (board) staticCircuitJson.push(board)
  const evaluateTraceObstacles = createTraceObstacleClearanceEvaluator(
    staticCircuitJson,
    {
      clearanceTolerance,
      traceClearance:
        drcOptions.traceClearance ?? RELAXED_DRC_OPTIONS.traceClearance,
      holeClearance:
        drcOptions.holeClearance ?? inputSrj.minTraceToHoleEdgeClearance,
    },
  )
  const evaluateViaPads = createViaPadClearanceEvaluator(staticCircuitJson, {
    clearanceTolerance,
    allowViaInPad: inputSrj.allowViaInPad,
    minClearance:
      drcOptions.viaToPadClearance ?? getViaToPadClearance(inputSrj),
  })
  const evaluateFixedCopper = createPipeline9FixedCopperDrcEvaluator({
    inputSrj,
    srjWithPointPairs,
    representedPadObstacleIndexes,
    includeTraceRules,
    traceClearance: drcOptions.traceClearance,
    viaClearance: drcOptions.viaToPadClearance,
  })
  const evaluate = (
    routedTraces: SimplifiedPcbTrace[],
    options: EvaluationOptions = {},
  ): Pipeline9AutoroutingDrcResult => {
    const traces = combinePreloadedAndRoutedTraces(
      inputSrj.traces ?? [],
      routedTraces,
    )
    const circuitJson = convertToCircuitJson(
      srjWithPointPairs,
      traces,
      conversionOptions,
    )
    if (board) circuitJson.push(board)
    const connMap = createDrcConnectivityMap(circuitJson)
    annotateTraceEndpointPorts(circuitJson)
    let clearances = padClearances?.size ? new Map(padClearances) : undefined
    if (includeTraceRules) {
      for (const trace of traces) {
        if (trace.minTraceClearance && trace.minTraceClearance > 0) {
          clearances ??= new Map<string, number>()
          clearances.set(trace.pcb_trace_id, trace.minTraceClearance)
        }
      }
    }
    const obstacleErrors = evaluateTraceObstacles(
      circuitJson,
      connMap,
      clearances,
      options.onlyTraceClearance,
    )
    if (options.onlyTraceClearance) {
      const errors = [
        ...obstacleErrors.traceErrors,
        ...obstacleErrors.viaErrors,
        ...obstacleErrors.padErrors,
        ...evaluateFixedCopper(traces, true),
      ]
      return {
        circuitJson,
        errors,
        errorsWithCenters: errors,
        locationAwareErrors: errors.filter((error) => Boolean(error.center)),
      }
    }
    const errors = [
      ...obstacleErrors.traceErrors,
      ...evaluateFixedCopper(traces),
      ...checkBoardTraceClearance(circuitJson, {
        board,
        includeMeasurements: includeBoardClearanceMeasurements,
      }),
      ...((options.includeTraceContinuity ??
        drcOptions.includeTraceContinuity) === false
        ? []
        : checkTraceContinuity(circuitJson, {
            includeMissingPorts: includeMissingConnectionPorts,
          })),
      ...(drcOptions.includeTypedTraceClearance === false
        ? []
        : [...obstacleErrors.viaErrors, ...obstacleErrors.padErrors]),
      ...obstacleErrors.holeErrors,
      ...evaluateViaPads(circuitJson, connMap),
      ...checkViaPairClearance(circuitJson, connMap, {
        clearanceTolerance,
        viaClearance:
          drcOptions.viaClearance ?? RELAXED_DRC_OPTIONS.viaClearance,
      }),
    ]
    const viasById = new Map(
      circuitJson.flatMap((element) =>
        element.type === "pcb_via"
          ? [[element.pcb_via_id, element] as const]
          : [],
      ),
    )
    const errorsWithCenters = errors.map((error): DrcError => {
      if (error.type === "pcb_via_trace_clearance_error") {
        const via = viasById.get(error.pcb_via_id as string)
        if (via) return { ...error, center: { x: via.x, y: via.y } }
      }
      if (error.center) return error
      if (error.pcb_center) return { ...error, center: error.pcb_center }
      return error
    })
    return {
      circuitJson,
      errors,
      errorsWithCenters,
      locationAwareErrors: errorsWithCenters.filter((error) =>
        Boolean(error.center),
      ),
    }
  }
  return Object.assign(evaluate, { evaluateFixedCopper })
}
