import type {
  SimpleRouteJson,
  SimplifiedPcbTrace,
  SimplifiedPcbTraces,
} from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getDrcErrorTraceIds } from "lib/utils/getDrcErrorTraceIds"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { createPipeline9AutoroutingDrcEvaluator } from "./createPipeline9AutoroutingDrcEvaluator"

export interface ClearanceViolationLocation {
  x: number
  y: number
}

export interface ClearanceViolationReport {
  connectionName: string
  pcbTraceId: string
  errorType: string
  message: string
  location?: ClearanceViolationLocation
  actualClearance?: number
  minimumClearance?: number
}

export interface Pipeline9FinalClearanceResult {
  violations: ClearanceViolationReport[]
  unroutedConnectionNames: string[]
  compliantTraces: SimplifiedPcbTraces
  errorMessage: string | null
}

function extractErrorLocation(
  error: Record<string, unknown>,
): ClearanceViolationLocation | undefined {
  const candidate = error.center ?? error.pcb_center
  if (typeof candidate !== "object" || candidate === null) {
    return undefined
  }
  const x = (candidate as { x?: unknown }).x
  const y = (candidate as { y?: unknown }).y
  if (
    typeof x === "number" &&
    Number.isFinite(x) &&
    typeof y === "number" &&
    Number.isFinite(y)
  ) {
    return { x, y }
  }
  return undefined
}

function collectErrorTraceIds(
  error: Record<string, unknown>,
  viaTraceIdByViaId: ReadonlyMap<string, string>,
): string[] {
  const traceIds = new Set<string>(getDrcErrorTraceIds(error))
  const viaIds: string[] = []
  if (typeof error.pcb_via_id === "string") {
    viaIds.push(error.pcb_via_id)
  }
  if (Array.isArray(error.pcb_via_ids)) {
    for (const viaId of error.pcb_via_ids) {
      if (typeof viaId === "string") {
        viaIds.push(viaId)
      }
    }
  }
  for (const viaId of viaIds) {
    const mappedTraceId = viaTraceIdByViaId.get(viaId)
    if (mappedTraceId) {
      traceIds.add(mappedTraceId)
    }
  }
  return Array.from(traceIds)
}

function formatClearanceViolationError(
  unroutedConnectionNames: readonly string[],
  violations: readonly ClearanceViolationReport[],
): string | null {
  if (violations.length === 0) {
    return null
  }
  const firstViolationByConnection = new Map<string, ClearanceViolationReport>()
  for (const violation of violations) {
    if (!firstViolationByConnection.has(violation.connectionName)) {
      firstViolationByConnection.set(violation.connectionName, violation)
    }
  }
  const details = unroutedConnectionNames.map((connectionName): string => {
    const violation = firstViolationByConnection.get(connectionName)
    if (!violation) {
      return connectionName
    }
    const locationText = violation.location
      ? ` at (${violation.location.x.toFixed(2)}, ${violation.location.y.toFixed(2)})`
      : ""
    const clearanceText =
      violation.actualClearance !== undefined &&
      violation.minimumClearance !== undefined
        ? `: ${violation.actualClearance.toFixed(3)}mm < ${violation.minimumClearance.toFixed(3)}mm`
        : ""
    return `${connectionName}${locationText} [${violation.errorType}${clearanceText}]`
  })
  return `Clearance violations prevent routing ${unroutedConnectionNames.length} connection(s): ${details.join("; ")}`
}

export function evaluatePipeline9FinalClearance({
  originalSrj,
  srjWithPointPairs,
  routedTraces,
}: {
  originalSrj: SimpleRouteJson
  srjWithPointPairs: SimpleRouteJson
  routedTraces: SimplifiedPcbTraces
}): Pipeline9FinalClearanceResult {
  const traceClearance =
    originalSrj.minTraceToPadEdgeClearance ??
    originalSrj.defaultObstacleMargin ??
    RELAXED_DRC_OPTIONS.traceClearance
  const viaClearance =
    originalSrj.minViaHoleEdgeToViaHoleEdgeClearance ??
    RELAXED_DRC_OPTIONS.viaClearance

  const evaluateDrc = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: originalSrj,
    srjWithPointPairs,
    includeBoardClearance: true,
    includeBoardClearanceMeasurements: true,
    drcOptions: {
      traceClearance,
      viaClearance,
      viaToPadClearance: getViaToPadClearance(originalSrj),
      holeClearance: originalSrj.minTraceToHoleEdgeClearance,
      includeTraceContinuity: false,
    },
  })

  const drcResult = evaluateDrc(routedTraces, { includeTraceContinuity: false })

  const routedTraceById = new Map<string, SimplifiedPcbTrace>()
  for (const trace of routedTraces) {
    routedTraceById.set(trace.pcb_trace_id, trace)
  }

  const viaTraceIdByViaId = new Map<string, string>()
  for (const element of drcResult.circuitJson) {
    if (
      element.type === "pcb_via" &&
      typeof element.pcb_via_id === "string" &&
      typeof element.pcb_trace_id === "string"
    ) {
      viaTraceIdByViaId.set(element.pcb_via_id, element.pcb_trace_id)
    }
  }

  const violations: ClearanceViolationReport[] = []
  const violatingConnectionNames = new Set<string>()
  const seenViolationKeys = new Set<string>()

  for (const error of drcResult.errorsWithCenters) {
    const participantTraceIds = collectErrorTraceIds(error, viaTraceIdByViaId)
    const location = extractErrorLocation(error)
    const errorType =
      typeof error.type === "string" ? error.type : "pcb_trace_error"
    const message =
      typeof error.message === "string"
        ? error.message
        : "Route violates required clearance"
    const actualClearance =
      typeof error.actual_clearance === "number" &&
      Number.isFinite(error.actual_clearance)
        ? error.actual_clearance
        : undefined
    const minimumClearance =
      typeof error.minimum_clearance === "number" &&
      Number.isFinite(error.minimum_clearance)
        ? error.minimum_clearance
        : undefined

    for (const pcbTraceId of participantTraceIds) {
      const trace = routedTraceById.get(pcbTraceId)
      if (!trace) continue
      const dedupeKey = `${trace.connection_name}|${pcbTraceId}|${errorType}|${location?.x ?? ""}|${location?.y ?? ""}|${message}`
      if (seenViolationKeys.has(dedupeKey)) continue
      seenViolationKeys.add(dedupeKey)

      violatingConnectionNames.add(trace.connection_name)
      violations.push({
        connectionName: trace.connection_name,
        pcbTraceId,
        errorType,
        message,
        location,
        actualClearance,
        minimumClearance,
      })
    }
  }

  const unroutedConnectionNames = Array.from(violatingConnectionNames).sort()
  const compliantTraces = routedTraces.filter(
    (trace) => !violatingConnectionNames.has(trace.connection_name),
  )

  return {
    violations,
    unroutedConnectionNames,
    compliantTraces,
    errorMessage: formatClearanceViolationError(
      unroutedConnectionNames,
      violations,
    ),
  }
}
