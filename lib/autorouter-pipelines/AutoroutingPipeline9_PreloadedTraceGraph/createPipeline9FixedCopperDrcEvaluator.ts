import { TraceClearanceIndex } from "lib/utils/autorouting-drc/TraceClearanceIndex"
import { getPipeline9RouteBounds } from "./getPipeline9RouteBounds"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import {
  createFixedObstacleViolationEvaluator,
  type FixedObstacleViolation,
} from "@tscircuit/repair04"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { convertPreloadedTraceToHdRoutes } from "./convertPreloadedTraceToHdRoutes"
import { getFixedCopperObstacleIndexes } from "./getFixedCopperObstacleIndexes"

type DrcError = Record<string, unknown>
type ViaLocationKey = string
type ViaGeometryKey = string
type PcbTraceId = string
type CachedTraceCheck = {
  geometry: string
  violations: FixedObstacleViolation[]
}

/** Retains earlier copper that has no pad identity in Circuit JSON. */
export const createPipeline9FixedCopperDrcEvaluator = ({
  inputSrj,
  srjWithPointPairs,
  representedPadObstacleIndexes,
  includeTraceRules = true,
  traceClearance,
  viaClearance,
}: {
  inputSrj: SimpleRouteJson
  srjWithPointPairs: SimpleRouteJson
  representedPadObstacleIndexes: ReadonlySet<number>
  includeTraceRules?: boolean
  traceClearance?: number
  viaClearance?: number
}): ((
  traces: SimplifiedPcbTrace[],
  onlyTraceClearance?: boolean,
) => DrcError[]) => {
  const fixedObstacleIndexes = getFixedCopperObstacleIndexes({
    inputSrj,
    representedPadObstacleIndexes,
  })
  const wireClearance = Math.max(
    traceClearance ?? RELAXED_DRC_OPTIONS.traceClearance,
    inputSrj.defaultObstacleMargin ?? 0,
    inputSrj.minTraceToPadEdgeClearance ?? 0,
  )
  const wireObstacleIndexes = new Set<number>()
  let regions: TraceClearanceIndex | undefined
  for (const obstacleIndex of fixedObstacleIndexes) {
    const obstacle = inputSrj.obstacles[obstacleIndex]!
    // Identified vias retain their existing via-specific evaluation.
    // Anonymous copper includes the earlier data wires from Core.
    if (includeTraceRules && obstacle.minTraceClearance) {
      regions ??= new TraceClearanceIndex()
      // The circumscribed circle also covers rotated obstacles.
      const { x, y } = obstacle.center
      regions.add(
        { minX: x, maxX: x, minY: y, maxY: y },
        obstacle.layers,
        Math.max(wireClearance, obstacle.minTraceClearance),
        Math.hypot(obstacle.width, obstacle.height) / 2,
      )
    }
    if (!obstacle.circuitJsonMetadata?.pcb_via_id) {
      wireObstacleIndexes.add(obstacleIndex)
    }
  }
  if (fixedObstacleIndexes.size === 0) {
    return (): DrcError[] => []
  }
  const fixedCopperSrj = {
    ...inputSrj,
    traces: undefined,
    connections: [...srjWithPointPairs.connections, ...inputSrj.connections],
  }
  const connMap = getConnectivityMapFromSimpleRouteJson(inputSrj)
  const clearance = Math.max(
    viaClearance ??
      getViaToPadClearance(inputSrj) ??
      RELAXED_DRC_OPTIONS.traceClearance,
    inputSrj.defaultObstacleMargin ?? 0,
    inputSrj.minViaEdgeToPadEdgeClearance ?? 0,
  )
  let checksByTraceId = new Map<PcbTraceId, CachedTraceCheck>()
  const errorsByViaGeometry = new Map<ViaGeometryKey, DrcError[]>()
  const evaluators = new Map<
    number,
    ReturnType<typeof createFixedObstacleViolationEvaluator>
  >()
  return (traces, onlyTraceClearance = false): DrcError[] => {
    const checkWireSegments =
      wireObstacleIndexes.size > 0 ||
      regions !== undefined ||
      (includeTraceRules &&
        traces.some((trace) => (trace.minTraceClearance ?? 0) > 0))
    if (onlyTraceClearance && !checkWireSegments) return []
    let viaGeometryKey: ViaGeometryKey | undefined
    if (!checkWireSegments) {
      viaGeometryKey = JSON.stringify(
        traces.map((trace) => [
          trace.pcb_trace_id,
          trace.connection_name,
          trace.route.filter((point) => point.route_type === "via"),
        ]),
      )
      const cachedErrors = errorsByViaGeometry.get(viaGeometryKey)
      if (cachedErrors !== undefined) return cachedErrors
    }
    const viaIds = new Map<ViaLocationKey, string>()
    const routes = traces.flatMap((trace, traceIndex) =>
      convertPreloadedTraceToHdRoutes(
        trace,
        traceIndex,
        inputSrj.layerCount,
        inputSrj.minViaPadDiameter ?? inputSrj.minViaDiameter ?? 0.3,
        connMap,
      )
        .filter((route) => checkWireSegments || route.vias.length > 0)
        .map((route) => {
          const point = trace.route[route.preloadedRoutePositionStart!]!
          let pcbViaId: string | undefined
          if (point.route_type === "via") {
            const key: ViaLocationKey = `${point.x},${point.y},${point.from_layer},${point.to_layer}`
            if (!viaIds.has(key)) viaIds.set(key, `via_${viaIds.size}`)
            pcbViaId = viaIds.get(key)!
          }
          return {
            ...route,
            // The obstacle checker resolves SRJ aliases, not connMap's synthetic net IDs.
            rootConnectionName: trace.connection_name,
            pcbViaId,
          }
        }),
    )
    const nextChecksByTraceId = new Map<PcbTraceId, CachedTraceCheck>()
    const violations: Array<
      FixedObstacleViolation & { requested: number; actual: number }
    > = []
    for (const [traceIndex, trace] of traces.entries()) {
      const traceRoutes = routes.filter(
        (route) => route.preloadedTraceIndex === traceIndex,
      )
      let local = includeTraceRules ? (trace.minTraceClearance ?? 0) : 0
      if (regions) {
        for (const route of traceRoutes) {
          if (route.vias.length) continue
          const bounds = getPipeline9RouteBounds({
            route,
            margin: route.traceThickness / 2,
          })
          local = Math.max(
            local,
            regions.getClearance(
              bounds,
              mapZToLayerName(route.route[0]!.z, inputSrj.layerCount),
            ),
          )
        }
      }
      if (onlyTraceClearance && !local) continue
      const searchClearance = Math.max(wireClearance, local)
      let copperGeometry = trace.route
      if (!checkWireSegments) {
        copperGeometry = trace.route.filter(
          (point) => point.route_type === "via",
        )
      }
      const geometry = JSON.stringify([
        trace.connection_name,
        trace.minTraceClearance,
        copperGeometry,
      ])
      let check = checksByTraceId.get(trace.pcb_trace_id)
      if (check?.geometry !== geometry) {
        // repair04 takes a single spacing. Reuse one evaluator per local
        // spacing without changing the distance for other routes.
        let evaluateObstacles = evaluators.get(searchClearance)
        if (!evaluateObstacles) {
          evaluateObstacles = createFixedObstacleViolationEvaluator({
            srj: fixedCopperSrj,
            routes,
            traceClearance: searchClearance,
            viaClearance: clearance,
          })
          evaluators.set(searchClearance, evaluateObstacles)
        }
        check = { geometry, violations: evaluateObstacles(traceRoutes) }
      }
      nextChecksByTraceId.set(trace.pcb_trace_id, check)
      for (const violation of check.violations) {
        const isWire = violation.kind === "wire"
        const obstacle = inputSrj.obstacles[violation.obstacleIndex]!
        const requested =
          isWire && includeTraceRules
            ? Math.max(
                trace.minTraceClearance ?? 0,
                obstacle.minTraceClearance ?? 0,
              )
            : 0
        if (onlyTraceClearance && !requested) continue
        if (
          isWire &&
          !requested &&
          !wireObstacleIndexes.has(violation.obstacleIndex)
        ) {
          continue
        }
        const actual =
          (isWire ? searchClearance : clearance) - violation.severity
        if (isWire && actual + 1e-8 >= Math.max(wireClearance, requested)) {
          continue
        }
        violations.push({
          ...violation,
          requested,
          actual,
          routeIndex: routes.indexOf(traceRoutes[violation.routeIndex]!),
        })
      }
    }
    checksByTraceId = nextChecksByTraceId
    // Preserve obstacle/route order when combining independently cached checks.
    violations.sort(
      (a, b) =>
        a.obstacleIndex - b.obstacleIndex || a.routeIndex - b.routeIndex,
    )
    const errors = violations
      .filter(({ obstacleIndex }) => fixedObstacleIndexes.has(obstacleIndex))
      .map((violation): DrcError => {
        const trace = traces[routes[violation.routeIndex]!.preloadedTraceIndex]!
        const pcbObstacleId =
          inputSrj.obstacles[violation.obstacleIndex]!.obstacleId ??
          `fixed_copper_obstacle_${violation.obstacleIndex}`
        if (violation.kind === "wire") {
          const { requested } = violation
          return {
            type: "pcb_trace_error",
            error_type: "pcb_trace_error",
            drc_source: "fixed_copper",
            pcb_trace_error_id: `fixed_copper_${trace.pcb_trace_id}_${violation.obstacleIndex}`,
            pcb_trace_id: trace.pcb_trace_id,
            pcb_obstacle_id: pcbObstacleId,
            center: violation.center,
            ...(requested > 0 && { min_trace_clearance: requested }),
            actual_clearance: violation.actual,
            minimum_clearance: Math.max(wireClearance, requested),
            message: "Trace is too close to fixed copper on its layer",
          }
        }
        return {
          type: "pcb_via_trace_clearance_error",
          error_type: "pcb_via_trace_clearance_error",
          drc_source: "fixed_copper",
          pcb_via_trace_clearance_error_id: `fixed_copper_${trace.pcb_trace_id}_${violation.obstacleIndex}_${routes[violation.routeIndex]!.pcbViaId}`,
          pcb_via_id: routes[violation.routeIndex]!.pcbViaId,
          pcb_trace_id: trace.pcb_trace_id,
          pcb_obstacle_id: pcbObstacleId,
          center: violation.center,
          actual_clearance: violation.actual,
          minimum_clearance: clearance,
          message: "Via is too close to fixed copper on a drilled layer",
        }
      })
    if (viaGeometryKey !== undefined) {
      if (errorsByViaGeometry.size >= 64) {
        errorsByViaGeometry.delete(errorsByViaGeometry.keys().next().value!)
      }
      errorsByViaGeometry.set(viaGeometryKey, errors)
    }
    return errors
  }
}
