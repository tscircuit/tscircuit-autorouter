import {
  type Point,
  isPointInsidePolygon,
  pointToSegmentDistance,
} from "@tscircuit/math-utils"
import type {
  SimpleRouteJson,
  SimplifiedPcbTrace,
  SimplifiedPcbTraces,
} from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getDrcErrorTraceIds } from "lib/utils/getDrcErrorTraceIds"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { createPipeline9AutoroutingDrcEvaluator } from "./createPipeline9AutoroutingDrcEvaluator"

const BOARD_EDGE_CLEARANCE_EPSILON = 1e-6

type BoardEdgeSegment = {
  start: Point
  end: Point
}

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
  const traceIds = new Set<string>()
  for (const participantId of getDrcErrorTraceIds(error)) {
    const mappedTraceId = viaTraceIdByViaId.get(participantId)
    traceIds.add(mappedTraceId ?? participantId)
  }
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

function getBoardOutlinePoints(srj: SimpleRouteJson): Point[] {
  if (srj.outline && srj.outline.length >= 3) {
    return srj.outline
  }
  const { minX, maxX, minY, maxY } = srj.bounds
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ]
}

function collectViaBoardEdgeViolations({
  originalSrj,
  srjWithPointPairs,
  routedTraces,
}: {
  originalSrj: SimpleRouteJson
  srjWithPointPairs: SimpleRouteJson
  routedTraces: SimplifiedPcbTraces
}): ClearanceViolationReport[] {
  const outlinePoints = getBoardOutlinePoints(originalSrj)
  if (outlinePoints.length < 3) {
    return []
  }
  const edges: BoardEdgeSegment[] = outlinePoints.map((start, index) => ({
    start,
    end: outlinePoints[(index + 1) % outlinePoints.length]!,
  }))
  const margin = originalSrj.minBoardEdgeClearance ?? 0
  const defaultViaDiameter =
    originalSrj.minViaDiameter ??
    getViaDimensions(srjWithPointPairs).padDiameter
  const violations: ClearanceViolationReport[] = []

  for (const trace of routedTraces) {
    for (const point of trace.route) {
      if (point.route_type !== "via") continue
      const viaDiameter = point.via_diameter ?? defaultViaDiameter
      const viaRadius = viaDiameter / 2
      const center: Point = { x: point.x, y: point.y }
      let minimumEdgeDistance = Number.POSITIVE_INFINITY
      for (const edge of edges) {
        const edgeDistance = pointToSegmentDistance(
          center,
          edge.start,
          edge.end,
        )
        if (edgeDistance < minimumEdgeDistance) {
          minimumEdgeDistance = edgeDistance
        }
      }
      const isInsideBoard = isPointInsidePolygon(center, outlinePoints)
      const actualClearance = isInsideBoard
        ? minimumEdgeDistance - viaRadius
        : -minimumEdgeDistance - viaRadius
      if (actualClearance + BOARD_EDGE_CLEARANCE_EPSILON >= margin) {
        continue
      }
      violations.push({
        connectionName: trace.connection_name,
        pcbTraceId: trace.pcb_trace_id,
        errorType: "pcb_placement_error",
        message: `Via too close to board edge (${actualClearance.toFixed(3)}mm < ${margin.toFixed(3)}mm required)`,
        location: { x: point.x, y: point.y },
        actualClearance,
        minimumClearance: margin,
      })
    }
  }

  return violations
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
    const rawActualClearance =
      error.actual_clearance ?? error.actual_board_edge_clearance
    const actualClearance =
      typeof rawActualClearance === "number" &&
      Number.isFinite(rawActualClearance)
        ? rawActualClearance
        : undefined
    const rawMinimumClearance =
      error.minimum_clearance ?? error.minimum_board_edge_clearance
    const minimumClearance =
      typeof rawMinimumClearance === "number" &&
      Number.isFinite(rawMinimumClearance)
        ? rawMinimumClearance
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

  for (const violation of collectViaBoardEdgeViolations({
    originalSrj,
    srjWithPointPairs,
    routedTraces,
  })) {
    const dedupeKey = `${violation.connectionName}|${violation.pcbTraceId}|${violation.errorType}|${violation.location?.x ?? ""}|${violation.location?.y ?? ""}|${violation.message}`
    if (seenViolationKeys.has(dedupeKey)) continue
    seenViolationKeys.add(dedupeKey)

    violatingConnectionNames.add(violation.connectionName)
    violations.push(violation)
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
