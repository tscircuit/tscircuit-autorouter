import type {
  SimpleRouteJson,
  SimplifiedPcbTrace,
  SimplifiedPcbTraces,
} from "lib/types"
import { combinePreloadedAndRoutedTraces } from "lib/utils/combinePreloadedAndRoutedTraces"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { createPipeline9AutoroutingDrcEvaluator } from "./createPipeline9AutoroutingDrcEvaluator"
import { filterPipeline9DrcErrorsAgainstBaseline } from "./filterPipeline9DrcErrorsAgainstBaseline"
import { addAutoroutingViaTraceIds } from "./Pipeline9JointDrcRepairSolver"

type DrcError = Record<string, unknown>

export interface Pipeline9ClearanceViolation {
  type: string
  message: string
  center?: { x: number; y: number }
}

export interface UnroutedConnectionReport {
  connectionName: string
  rootConnectionName?: string
  pcbTraceId: string
  reason: string
  locations: Array<{ x: number; y: number }>
  violations: Pipeline9ClearanceViolation[]
}

const getErrorCenter = (
  error: DrcError,
): { x: number; y: number } | undefined => {
  const candidate =
    error.center && typeof error.center === "object"
      ? (error.center as Record<string, unknown>)
      : error.pcb_center && typeof error.pcb_center === "object"
        ? (error.pcb_center as Record<string, unknown>)
        : undefined
  if (
    typeof candidate?.x === "number" &&
    Number.isFinite(candidate.x) &&
    typeof candidate.y === "number" &&
    Number.isFinite(candidate.y)
  ) {
    return { x: candidate.x, y: candidate.y }
  }
  return undefined
}

const getInvolvedTraceIds = (
  error: DrcError,
  knownTraceIds: ReadonlySet<string>,
): string[] => {
  const ids = new Set<string>()
  if (typeof error.pcb_trace_id === "string") {
    ids.add(error.pcb_trace_id)
  }
  if (Array.isArray(error.pcb_trace_ids)) {
    for (const id of error.pcb_trace_ids) {
      if (typeof id === "string") ids.add(id)
    }
  }
  // Trace-to-trace clearance errors encode both traces in pcb_trace_error_id as
  // `overlap_<traceA>_<traceB>` while only placing traceA on `pcb_trace_id`.
  if (
    typeof error.pcb_trace_id === "string" &&
    typeof error.pcb_trace_error_id === "string"
  ) {
    const prefix = `overlap_${error.pcb_trace_id}_`
    if (error.pcb_trace_error_id.startsWith(prefix)) {
      const peerId = error.pcb_trace_error_id.slice(prefix.length)
      if (knownTraceIds.has(peerId)) {
        ids.add(peerId)
      }
    }
  }
  return [...ids]
}

const dedupeLocations = (
  locations: Array<{ x: number; y: number }>,
): Array<{ x: number; y: number }> => {
  const seen = new Set<string>()
  const unique: Array<{ x: number; y: number }> = []
  for (const loc of locations) {
    const key = `${loc.x.toFixed(4)},${loc.y.toFixed(4)}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(loc)
  }
  return unique
}

const getRootConnectionName = (
  connectionName: string,
  originalConnectionNames: ReadonlySet<string>,
): string | undefined => {
  if (originalConnectionNames.has(connectionName)) return connectionName
  const stripped = connectionName.replace(/_mst\d+$/, "")
  return originalConnectionNames.has(stripped) ? stripped : undefined
}

const getFallbackTraceLocation = (
  trace: SimplifiedPcbTrace,
): { x: number; y: number } | undefined => {
  const firstPoint = trace.route[0]
  if (!firstPoint) return undefined
  if ("x" in firstPoint && "y" in firstPoint) {
    return { x: firstPoint.x, y: firstPoint.y }
  }
  if ("start" in firstPoint) {
    return { x: firstPoint.start.x, y: firstPoint.start.y }
  }
  return undefined
}

/**
 * Iteratively removes newly routed traces that still violate requested
 * clearances and returns structured unrouted-connection reports with violation
 * locations so returned routes stay clearance-clean.
 */
export const filterPipeline9ClearanceViolatingTraces = ({
  inputSrj,
  srjWithPointPairs,
  fixedTraces,
  routedTraces,
}: {
  inputSrj: SimpleRouteJson
  srjWithPointPairs: SimpleRouteJson
  fixedTraces: SimplifiedPcbTraces
  routedTraces: SimplifiedPcbTraces
}): {
  acceptedTraces: SimplifiedPcbTraces
  unroutedConnections: UnroutedConnectionReport[]
} => {
  if (routedTraces.length === 0) {
    return { acceptedTraces: [], unroutedConnections: [] }
  }

  const evaluatorSrj: SimpleRouteJson = {
    ...inputSrj,
    traces: fixedTraces,
  }
  const traceClearance =
    inputSrj.minTraceToPadEdgeClearance ?? inputSrj.defaultObstacleMargin ?? 0.1
  const viaClearance = inputSrj.minViaHoleEdgeToViaHoleEdgeClearance ?? 0.1
  const evaluateClearanceDrc = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: evaluatorSrj,
    srjWithPointPairs,
    includeBoardClearance: true,
    drcOptions: {
      includeTraceContinuity: false,
      traceClearance,
      viaClearance,
      holeClearance: inputSrj.minTraceToHoleEdgeClearance,
      viaToPadClearance: getViaToPadClearance(inputSrj),
    },
  })

  const fixedTraceIds = new Set(fixedTraces.map((trace) => trace.pcb_trace_id))
  const baselineResult = evaluateClearanceDrc([])
  const baselineErrors = addAutoroutingViaTraceIds({
    errors: baselineResult.errorsWithCenters,
    circuitJson: baselineResult.circuitJson,
    evaluatedTraceIds: fixedTraceIds,
  })

  const originalConnectionNames = new Set(
    inputSrj.connections.map((conn) => conn.name),
  )
  let remainingTraces = [...routedTraces]
  const unroutedConnections: UnroutedConnectionReport[] = []

  for (let pass = 0; pass < routedTraces.length; pass++) {
    const remainingTraceById = new Map(
      remainingTraces.map((trace) => [trace.pcb_trace_id, trace] as const),
    )
    const evaluatedTraceIds = new Set(
      combinePreloadedAndRoutedTraces(fixedTraces, remainingTraces).map(
        (trace) => trace.pcb_trace_id,
      ),
    )
    const drcResult = evaluateClearanceDrc(remainingTraces)
    const annotatedErrors = addAutoroutingViaTraceIds({
      errors: drcResult.errorsWithCenters,
      circuitJson: drcResult.circuitJson,
      evaluatedTraceIds,
    })
    const activeErrors = filterPipeline9DrcErrorsAgainstBaseline({
      errors: annotatedErrors,
      baselineErrors,
    })
    if (activeErrors.length === 0) break

    const violationsByTraceId = new Map<
      string,
      {
        violations: Pipeline9ClearanceViolation[]
        selfObstacleViolations: number
      }
    >()

    for (const error of activeErrors) {
      const involved = getInvolvedTraceIds(error, evaluatedTraceIds).filter(
        (traceId) => remainingTraceById.has(traceId),
      )
      if (involved.length === 0) continue
      const violation: Pipeline9ClearanceViolation = {
        type: String(error.type ?? error.error_type ?? "pcb_trace_error"),
        message: String(error.message ?? "Clearance violation"),
        center: getErrorCenter(error),
      }
      const isSingleTraceViolation = involved.length === 1
      for (const traceId of involved) {
        const entry = violationsByTraceId.get(traceId) ?? {
          violations: [],
          selfObstacleViolations: 0,
        }
        entry.violations.push(violation)
        if (isSingleTraceViolation) entry.selfObstacleViolations++
        violationsByTraceId.set(traceId, entry)
      }
    }

    if (violationsByTraceId.size === 0) break

    const candidateTraceIds = [...violationsByTraceId.keys()].sort((a, b) => {
      const aStats = violationsByTraceId.get(a)!
      const bStats = violationsByTraceId.get(b)!
      if (bStats.selfObstacleViolations !== aStats.selfObstacleViolations) {
        return bStats.selfObstacleViolations - aStats.selfObstacleViolations
      }
      if (bStats.violations.length !== aStats.violations.length) {
        return bStats.violations.length - aStats.violations.length
      }
      const aTrace = remainingTraceById.get(a)!
      const bTrace = remainingTraceById.get(b)!
      const connCmp = aTrace.connection_name.localeCompare(
        bTrace.connection_name,
      )
      return connCmp !== 0 ? connCmp : a.localeCompare(b)
    })

    const dropTraceId = candidateTraceIds[0]!
    const droppedTrace = remainingTraceById.get(dropTraceId)!
    const { violations } = violationsByTraceId.get(dropTraceId)!
    const violationCenters = violations
      .map((violation) => violation.center)
      .filter(
        (center): center is { x: number; y: number } => center !== undefined,
      )
    const fallbackLocation = getFallbackTraceLocation(droppedTrace)
    const locations = dedupeLocations(
      violationCenters.length > 0
        ? violationCenters
        : fallbackLocation
          ? [fallbackLocation]
          : [],
    )
    unroutedConnections.push({
      connectionName: droppedTrace.connection_name,
      rootConnectionName: getRootConnectionName(
        droppedTrace.connection_name,
        originalConnectionNames,
      ),
      pcbTraceId: droppedTrace.pcb_trace_id,
      reason:
        violations.length === 1
          ? violations[0]!.message
          : `${violations.length} clearance violations: ${violations[0]!.message}`,
      locations,
      violations,
    })

    remainingTraces = remainingTraces.filter(
      (trace) => trace.pcb_trace_id !== dropTraceId,
    )
  }

  unroutedConnections.sort((a, b) => {
    const connCmp = a.connectionName.localeCompare(b.connectionName)
    return connCmp !== 0 ? connCmp : a.pcbTraceId.localeCompare(b.pcbTraceId)
  })

  return {
    acceptedTraces: remainingTraces,
    unroutedConnections,
  }
}
