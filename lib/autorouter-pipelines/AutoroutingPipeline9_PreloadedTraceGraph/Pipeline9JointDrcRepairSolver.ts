import { isExistingMultilayerObstacle } from "lib/utils/isExistingMultilayerObstacle"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import type { AnyCircuitElement } from "circuit-json"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import { Pipeline9ClearanceProjectionSolver } from "./Pipeline9ClearanceProjectionSolver"
import {
  AutoroutingDrcEngine,
  type DrcEvaluator,
  GlobalDrcBranchPortfolioSolver,
  TraceContactGuard,
  TraceContactRepairSolver,
  type SimpleRouteJson as RepairSimpleRouteJson,
  type SimplifiedPcbTraces as RepairSimplifiedPcbTraces,
} from "high-density-repair03/lib"
import { BaseSolver } from "lib/solvers/BaseSolver"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import { combinePreloadedAndRoutedTraces } from "lib/utils/combinePreloadedAndRoutedTraces"
import { createPipeline9AutoroutingDrcEvaluator } from "./createPipeline9AutoroutingDrcEvaluator"
import { createPipeline9ReferenceDrcGuard } from "./createPipeline9ReferenceDrcGuard"
import { canValidatePipeline9ReferenceCopper } from "./canValidatePipeline9ReferenceCopper"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import type {
  Obstacle,
  SimpleRouteConnection,
  SimpleRouteJson,
  SimplifiedPcbTrace,
} from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import { createHdRoutesToSimplifiedPcbTracesConverter } from "lib/utils/convertHdRoutesToSimplifiedPcbTraces"
import {
  applyPipeline9ClearancePrecisionRepairs,
  type ClearanceMarginDrcEvaluator,
} from "./applyPipeline9ClearancePrecisionRepairs"
import { getPipeline9BoundedRepairBudget } from "./applyPipeline9BoundedRegionalRepairs"
import { Pipeline9RegionalB01RepairSolver } from "./Pipeline9RegionalB01RepairSolver"
import { Pipeline9BoundedRegionalRepairSolver } from "./Pipeline9BoundedRegionalRepairSolver"
import { Pipeline9RepairResultSelectionSolver } from "./Pipeline9RepairResultSelectionSolver"
import { applyPipeline9TerminalEscapeRelocations } from "./applyPipeline9TerminalEscapeRelocations"
import { assignUniquePcbTraceIdsToNewTraces } from "./assignUniquePcbTraceIdsToNewTraces"
import {
  type PreloadedHighDensityRoute,
  convertPreloadedTraceToHdRoutes,
} from "./convertPreloadedTraceToHdRoutes"
import { filterPipeline9DrcErrorsAgainstBaseline } from "./filterPipeline9DrcErrorsAgainstBaseline"
import { getPipeline9ClearanceMarginErrors } from "./getPipeline9ClearanceMarginErrors"
import { getPipeline9PreloadedTraceIdsInInitialDrcRegions } from "./getPipeline9PreloadedTraceIdsInInitialDrcRegions"
import { getPipeline9PreloadedViaPairTraceGroups } from "./getPipeline9PreloadedViaPairTraceGroups"
import { mergePipeline9MovablePreloadedVias } from "./mergePipeline9MovablePreloadedVias"
import { normalizePipeline9DrcErrorsForRepair } from "./normalizePipeline9DrcErrorsForRepair"
import {
  getPipeline9DrcErrors,
  getPipeline9RouteIndexByTraceId,
  type Pipeline9CollapsedTraceParticipant,
  type Pipeline9PreloadRepairTraceIds,
} from "./pipeline9JointDrcRepairUtils"
import { preparePipeline9DrcRoutedTracesWithMetadata } from "./preparePipeline9DrcRoutedTraces"
import { rejoinPipeline9SharedVias } from "./rejoinPipeline9SharedVias"

// Finish Circuit JSON repairs before targeting projected earlier copper.
// The reference score can be zero only when both groups are clear.
const prioritizeCircuitJsonDrcErrors = <T extends Record<string, unknown>>(
  errors: T[],
): T[] => {
  const circuitJsonErrors = errors.filter(
    (error) => error.drc_source !== "fixed_copper",
  )
  return circuitJsonErrors.length > 0 ? circuitJsonErrors : errors
}

const EXACT_REPAIR_MAX_ITERATIONS = 32
const EXACT_REPAIR_BROAD_MAX_ITERATIONS = 12
const INDEXED_DRC_CANDIDATE_CACHE_SIZE = 64

type DrcCandidateKey = string & { readonly __brand: "DrcCandidateKey" }

type Pipeline9JointDrcRepairSolverParams = {
  srj: SimpleRouteJson
  srjWithPointPairs: SimpleRouteJson
  originalSrj: SimpleRouteJson
  newConnections: SimpleRouteConnection[]
  newHdRoutes: HighDensityRoute[]
  /** Baseline before the preceding intermediate global repair, when present. */
  originalNewHdRoutes?: HighDensityRoute[]
  updatedPreloadedTraces: SimplifiedPcbTrace[]
  mutatedPreloadedTraceIds: ReadonlySet<string>
  connMap: ConnectivityMap
  obstacles: Obstacle[]
  layerCount: number
  defaultViaDiameter: number
  defaultViaHoleDiameter: number
  effort: number
  colorMap: Record<string, string>
}

type MovablePreloadedSection = {
  originalTrace: SimplifiedPcbTrace
  originalRoutePositionStart: number
  originalRoutePositionEnd: number
  syntheticConnectionName: string
  evaluationTraceId: string
  hdRoute: HighDensityRoute
}

type PreloadedTraceSectionGroup = {
  routePositionStart: number
  routePositionEnd: number
  routes: PreloadedHighDensityRoute[]
}

type PreparedCandidateDrcInput = {
  evaluatedTraces: SimplifiedPcbTrace[]
  movableTraceIds: ReadonlySet<string>
  originalTraceIdByEvaluationTraceId: ReadonlyMap<string, string>
  routedTraces: SimplifiedPcbTrace[]
  solverTraceIdByEvaluationTraceId: ReadonlyMap<string, string>
}

type NormalizedCandidateDrcResult = {
  errors: Array<Record<string, unknown>>
  errorsWithCenters: Array<Record<string, unknown>>
}

const POINT_EPSILON = 1e-9

const getAutoroutingViaElements = (
  traces: readonly SimplifiedPcbTrace[],
): AnyCircuitElement[] => {
  const viaLocations = new Set<string>()
  const vias: AnyCircuitElement[] = []
  for (const trace of traces) {
    for (const routePoint of trace.route) {
      if (routePoint.route_type !== "via") continue
      const locationKey = `${routePoint.x},${routePoint.y},${routePoint.from_layer},${routePoint.to_layer}`
      if (viaLocations.has(locationKey)) continue
      viaLocations.add(locationKey)
      vias.push({
        type: "pcb_via",
        pcb_via_id: `via_${vias.length}`,
        pcb_trace_id: trace.pcb_trace_id,
      } as AnyCircuitElement)
    }
  }
  return vias
}

export const addAutoroutingViaTraceIds = ({
  errors,
  circuitJson,
  evaluatedTraceIds,
}: {
  errors: Array<Record<string, unknown>>
  circuitJson: AnyCircuitElement[]
  evaluatedTraceIds: ReadonlySet<string>
}): Array<Record<string, unknown>> => {
  const traceIdByViaId = new Map(
    circuitJson.flatMap((element) =>
      element.type === "pcb_via" &&
      typeof element.pcb_via_id === "string" &&
      typeof element.pcb_trace_id === "string"
        ? [[element.pcb_via_id, element.pcb_trace_id] as const]
        : [],
    ),
  )
  return errors.map((error) => {
    const explicitViaIds = [
      ...(typeof error.pcb_via_id === "string" ? [error.pcb_via_id] : []),
      ...(Array.isArray(error.pcb_via_ids)
        ? error.pcb_via_ids.filter(
            (viaId): viaId is string => typeof viaId === "string",
          )
        : []),
    ]
    const primaryTraceId =
      typeof error.pcb_trace_id === "string" ? error.pcb_trace_id : undefined
    const pairPrefix = primaryTraceId ? `overlap_${primaryTraceId}_` : undefined
    const encodedPairTraceId =
      pairPrefix &&
      typeof error.pcb_trace_error_id === "string" &&
      error.pcb_trace_error_id.startsWith(pairPrefix)
        ? error.pcb_trace_error_id.slice(pairPrefix.length)
        : undefined
    const encodedViaIdCandidate =
      typeof error.pcb_trace_error_id === "string"
        ? error.pcb_trace_error_id.match(/_(via_\d+)$/)?.[1]
        : undefined
    const encodedViaId =
      explicitViaIds.length === 0 &&
      encodedViaIdCandidate &&
      traceIdByViaId.has(encodedViaIdCandidate) &&
      !(encodedPairTraceId && evaluatedTraceIds.has(encodedPairTraceId))
        ? encodedViaIdCandidate
        : undefined
    const viaIds = [
      ...explicitViaIds,
      ...(encodedViaId ? [encodedViaId] : []),
    ].filter(
      (viaId, viaIndex, allViaIds) => allViaIds.indexOf(viaId) === viaIndex,
    )
    const traceIds = [
      ...(typeof error.pcb_trace_id === "string" ? [error.pcb_trace_id] : []),
      ...(Array.isArray(error.pcb_trace_ids)
        ? error.pcb_trace_ids.filter(
            (traceId): traceId is string => typeof traceId === "string",
          )
        : []),
      ...viaIds.flatMap((viaId) => {
        const traceId = traceIdByViaId.get(viaId)
        return traceId ? [traceId] : []
      }),
    ].filter(
      (traceId, traceIndex, allTraceIds) =>
        allTraceIds.indexOf(traceId) === traceIndex,
    )
    return {
      ...error,
      ...(viaIds.length > 0
        ? { pcb_via_id: viaIds[0], pcb_via_ids: viaIds }
        : {}),
      ...(viaIds.length > 0 && traceIds.length > 0
        ? { pcb_trace_ids: traceIds }
        : {}),
    }
  })
}

const pointsAreEqual = (
  left: HighDensityRoute["route"][number],
  right: HighDensityRoute["route"][number],
) =>
  Math.abs(left.x - right.x) <= POINT_EPSILON &&
  Math.abs(left.y - right.y) <= POINT_EPSILON &&
  left.z === right.z

const pointsHaveSamePosition = (
  left: HighDensityRoute["route"][number],
  right: HighDensityRoute["route"][number],
) =>
  Math.abs(left.x - right.x) <= POINT_EPSILON &&
  Math.abs(left.y - right.y) <= POINT_EPSILON

const combinePreloadedTraceSectionGroup = ({
  trace,
  sectionGroup,
  syntheticConnectionName,
}: {
  trace: SimplifiedPcbTrace
  sectionGroup: PreloadedTraceSectionGroup
  syntheticConnectionName: string
}): HighDensityRoute => {
  const traceSections = sectionGroup.routes
  if (traceSections.length === 0) {
    throw new Error(
      `Pipeline9 cannot exactly repair empty preloaded section for trace "${trace.pcb_trace_id}"`,
    )
  }

  const route: HighDensityRoute["route"] = []
  for (const section of traceSections) {
    if (route.length === 0) {
      route.push(...section.route)
      continue
    }
    const previousEnd = route.at(-1)!
    // A via's two points share its exact centre; a wire end only matches it
    // within rounding, so the joint point takes the via's coordinates.
    const isVia = section.route[0]?.z !== section.route.at(-1)?.z
    if (section.route[0] && pointsAreEqual(previousEnd, section.route[0])) {
      if (isVia) route[route.length - 1] = section.route[0]
      route.push(...section.route.slice(1))
      continue
    }
    if (
      section.route.at(-1) &&
      pointsAreEqual(previousEnd, section.route.at(-1)!)
    ) {
      if (isVia) route[route.length - 1] = section.route.at(-1)!
      route.push(...section.route.slice(0, -1).reverse())
      continue
    }
    throw new Error(
      `Pipeline9 cannot reconnect preloaded trace "${trace.pcb_trace_id}" for exact repair`,
    )
  }

  const startsAtTraceTerminal = sectionGroup.routePositionStart === 0
  const endsAtTraceTerminal =
    sectionGroup.routePositionEnd === trace.route.length - 1
  const startPcbPortId = startsAtTraceTerminal ? trace.connectsTo?.[0] : null
  const endPcbPortId = endsAtTraceTerminal ? trace.connectsTo?.at(-1) : null
  if (startPcbPortId && route[0]) {
    route[0] = { ...route[0], pcb_port_id: startPcbPortId }
  }
  if (endPcbPortId && route.at(-1)) {
    route[route.length - 1] = {
      ...route.at(-1)!,
      pcb_port_id: endPcbPortId,
    }
  }

  return {
    connectionName: syntheticConnectionName,
    rootConnectionName: trace.connection_name,
    traceThickness: Math.max(
      ...traceSections.map((section) => section.traceThickness),
    ),
    viaDiameter: Math.max(
      ...traceSections.map((section) => section.viaDiameter),
    ),
    route,
    vias: route.slice(0, -1).flatMap((point, pointIndex) => {
      const nextPoint = route[pointIndex + 1]!
      return point.z !== nextPoint.z && pointsHaveSamePosition(point, nextPoint)
        ? [{ x: nextPoint.x, y: nextPoint.y }]
        : []
    }),
  }
}

const getPreloadedTraceSectionGroups = ({
  trace,
  traceIndex,
  layerCount,
  defaultViaDiameter,
  connMap,
}: {
  trace: SimplifiedPcbTrace
  traceIndex: number
  layerCount: number
  defaultViaDiameter: number
  connMap: ConnectivityMap
}): PreloadedTraceSectionGroup[] => {
  const throughObstaclePositions = trace.route.flatMap(
    (routePoint, routePosition) =>
      routePoint.route_type === "through_obstacle" ? [routePosition] : [],
  )
  const sectionGroups = new Map<number, PreloadedTraceSectionGroup>()
  const primitiveRoutes = convertPreloadedTraceToHdRoutes(
    trace,
    traceIndex,
    layerCount,
    defaultViaDiameter,
    connMap,
  )

  for (const primitiveRoute of primitiveRoutes) {
    const routePositionStart = primitiveRoute.preloadedRoutePositionStart
    const routePositionEnd = primitiveRoute.preloadedRoutePositionEnd
    if (routePositionStart === undefined || routePositionEnd === undefined) {
      throw new Error(
        `Pipeline9 preloaded trace section is missing route positions for "${trace.pcb_trace_id}"`,
      )
    }
    if (trace.route[routePositionStart]?.route_type === "through_obstacle") {
      continue
    }
    const sectionIndex = throughObstaclePositions.filter(
      (routePosition) => routePosition < routePositionStart,
    ).length
    const sectionGroup = sectionGroups.get(sectionIndex) ?? {
      routePositionStart,
      routePositionEnd,
      routes: [],
    }
    sectionGroup.routePositionStart = Math.min(
      sectionGroup.routePositionStart,
      routePositionStart,
    )
    sectionGroup.routePositionEnd = Math.max(
      sectionGroup.routePositionEnd,
      routePositionEnd,
    )
    sectionGroup.routes.push(primitiveRoute)
    sectionGroups.set(sectionIndex, sectionGroup)
  }

  return [...sectionGroups.values()]
}

const getTraceIdsFromDrcErrors = ({
  errors,
  circuitJson,
}: {
  errors: Array<Record<string, unknown>>
  circuitJson: AnyCircuitElement[]
}): Set<string> => {
  const traceIdByViaId = new Map(
    circuitJson.flatMap((element) =>
      element.type === "pcb_via" &&
      typeof element.pcb_via_id === "string" &&
      typeof element.pcb_trace_id === "string"
        ? [[element.pcb_via_id, element.pcb_trace_id] as const]
        : [],
    ),
  )
  const traceIds = new Set<string>()
  for (const error of errors) {
    const primaryTraceId =
      typeof error.pcb_trace_id === "string" ? error.pcb_trace_id : undefined
    const explicitViaIds = [
      ...(typeof error.pcb_via_id === "string" ? [error.pcb_via_id] : []),
      ...(Array.isArray(error.pcb_via_ids)
        ? error.pcb_via_ids.filter(
            (viaId): viaId is string => typeof viaId === "string",
          )
        : []),
    ]
    if (typeof error.pcb_trace_id === "string") {
      traceIds.add(error.pcb_trace_id)
    }
    if (Array.isArray(error.pcb_trace_ids)) {
      for (const traceId of error.pcb_trace_ids) {
        if (typeof traceId === "string") traceIds.add(traceId)
      }
    }
    if (typeof error.pcb_via_id === "string") {
      const traceId = traceIdByViaId.get(error.pcb_via_id)
      if (traceId) traceIds.add(traceId)
    }
    if (Array.isArray(error.pcb_via_ids)) {
      for (const viaId of error.pcb_via_ids) {
        if (typeof viaId !== "string") continue
        const traceId = traceIdByViaId.get(viaId)
        if (traceId) traceIds.add(traceId)
      }
    }
    const pairPrefix = primaryTraceId ? `overlap_${primaryTraceId}_` : undefined
    if (
      pairPrefix &&
      typeof error.pcb_trace_error_id === "string" &&
      error.pcb_trace_error_id.startsWith(pairPrefix)
    ) {
      const encodedOtherTraceId = error.pcb_trace_error_id.slice(
        pairPrefix.length,
      )
      if (!explicitViaIds.includes(encodedOtherTraceId)) {
        traceIds.add(encodedOtherTraceId)
      }
    }
  }
  return traceIds
}

export const remapDrcTraceIds = (
  errors: Array<Record<string, unknown>>,
  solverTraceIdByEvaluationTraceId: ReadonlyMap<string, string>,
): Array<Record<string, unknown>> =>
  errors.map((error) => {
    const explicitEvaluationTraceIds = Array.isArray(error.pcb_trace_ids)
      ? error.pcb_trace_ids.filter(
          (traceId): traceId is string => typeof traceId === "string",
        )
      : []
    const primaryEvaluationTraceId =
      typeof error.pcb_trace_id === "string" ? error.pcb_trace_id : undefined
    const pairPrefix = primaryEvaluationTraceId
      ? `overlap_${primaryEvaluationTraceId}_`
      : undefined
    const encodedOtherEvaluationTraceId =
      pairPrefix &&
      typeof error.pcb_trace_error_id === "string" &&
      error.pcb_trace_error_id.startsWith(pairPrefix)
        ? error.pcb_trace_error_id.slice(pairPrefix.length)
        : undefined
    const explicitViaIds = [
      ...(typeof error.pcb_via_id === "string" ? [error.pcb_via_id] : []),
      ...(Array.isArray(error.pcb_via_ids)
        ? error.pcb_via_ids.filter(
            (viaId): viaId is string => typeof viaId === "string",
          )
        : []),
    ]
    const encodedIdentityIsVia =
      encodedOtherEvaluationTraceId !== undefined &&
      explicitViaIds.includes(encodedOtherEvaluationTraceId)
    const evaluationTraceIds = [
      primaryEvaluationTraceId,
      ...explicitEvaluationTraceIds,
      encodedIdentityIsVia ? undefined : encodedOtherEvaluationTraceId,
    ].filter((traceId): traceId is string => typeof traceId === "string")
    const evaluationTraceIdsBySolverTraceId = new Map<string, Set<string>>()
    for (const evaluationTraceId of evaluationTraceIds) {
      const solverTraceId =
        solverTraceIdByEvaluationTraceId.get(evaluationTraceId) ??
        evaluationTraceId
      const collapsedEvaluationTraceIds =
        evaluationTraceIdsBySolverTraceId.get(solverTraceId) ??
        new Set<string>()
      collapsedEvaluationTraceIds.add(evaluationTraceId)
      evaluationTraceIdsBySolverTraceId.set(
        solverTraceId,
        collapsedEvaluationTraceIds,
      )
    }
    const collapsedTraceParticipants: Pipeline9CollapsedTraceParticipant[] = [
      ...evaluationTraceIdsBySolverTraceId,
    ].flatMap(([solverTraceId, collapsedEvaluationTraceIds]) =>
      collapsedEvaluationTraceIds.size > 1
        ? [
            {
              solverTraceId,
              evaluationTraceIds: [...collapsedEvaluationTraceIds],
            },
          ]
        : [],
    )
    const primarySolverTraceId = primaryEvaluationTraceId
      ? (solverTraceIdByEvaluationTraceId.get(primaryEvaluationTraceId) ??
        primaryEvaluationTraceId)
      : undefined
    const explicitSolverTraceIds = explicitEvaluationTraceIds.map(
      (traceId) => solverTraceIdByEvaluationTraceId.get(traceId) ?? traceId,
    )
    const encodedOtherSolverTraceId = encodedOtherEvaluationTraceId
      ? encodedIdentityIsVia
        ? encodedOtherEvaluationTraceId
        : (solverTraceIdByEvaluationTraceId.get(
            encodedOtherEvaluationTraceId,
          ) ?? encodedOtherEvaluationTraceId)
      : undefined
    const remappingChangesIdentity =
      primarySolverTraceId !== primaryEvaluationTraceId ||
      explicitSolverTraceIds.some(
        (traceId, traceIndex) =>
          traceId !== explicitEvaluationTraceIds[traceIndex],
      ) ||
      encodedOtherSolverTraceId !== encodedOtherEvaluationTraceId
    if (!remappingChangesIdentity) return error

    return {
      ...error,
      ...(primaryEvaluationTraceId
        ? { pcb_trace_id: primarySolverTraceId }
        : {}),
      ...(Array.isArray(error.pcb_trace_ids)
        ? { pcb_trace_ids: explicitSolverTraceIds }
        : {}),
      ...(primarySolverTraceId && encodedOtherSolverTraceId
        ? {
            pcb_trace_error_id: `overlap_${primarySolverTraceId}_${encodedOtherSolverTraceId}`,
          }
        : {}),
      ...(collapsedTraceParticipants.length > 0
        ? { __collapsed_trace_participants: collapsedTraceParticipants }
        : {}),
    }
  })

const createSyntheticConnection = (
  movableSection: MovablePreloadedSection,
  layerCount: number,
): SimpleRouteConnection => {
  const start = movableSection.hdRoute.route[0]!
  const end = movableSection.hdRoute.route.at(-1)!
  return {
    name: movableSection.syntheticConnectionName,
    rootConnectionName: movableSection.hdRoute.rootConnectionName,
    __netConnectionName: movableSection.originalTrace.connection_name,
    nominalTraceWidth: movableSection.hdRoute.traceThickness,
    pointsToConnect: [
      {
        x: start.x,
        y: start.y,
        layer: mapZToLayerName(start.z, layerCount),
        pointId: `${movableSection.syntheticConnectionName}:start`,
      },
      {
        x: end.x,
        y: end.y,
        layer: mapZToLayerName(end.z, layerCount),
        pointId: `${movableSection.syntheticConnectionName}:end`,
      },
    ],
  }
}

const rebuildPreloadedTraceFromSections = ({
  originalTrace,
  repairedSections,
}: {
  originalTrace: SimplifiedPcbTrace
  repairedSections: Array<{
    routePositionStart: number
    routePositionEnd: number
    route: SimplifiedPcbTrace["route"]
  }>
}): SimplifiedPcbTrace => {
  const rebuiltRoute: SimplifiedPcbTrace["route"] = []
  let originalRoutePosition = 0
  for (const repairedSection of [...repairedSections].sort(
    (left, right) => left.routePositionStart - right.routePositionStart,
  )) {
    if (repairedSection.routePositionStart < originalRoutePosition) {
      throw new Error(
        `Pipeline9 found overlapping repaired sections for preloaded trace "${originalTrace.pcb_trace_id}"`,
      )
    }
    rebuiltRoute.push(
      ...originalTrace.route.slice(
        originalRoutePosition,
        repairedSection.routePositionStart,
      ),
      ...repairedSection.route,
    )
    originalRoutePosition = repairedSection.routePositionEnd + 1
  }
  rebuiltRoute.push(...originalTrace.route.slice(originalRoutePosition))

  return {
    ...originalTrace,
    __replaces_pcb_trace_id: originalTrace.pcb_trace_id,
    route: rebuiltRoute,
  }
}

export const getPipeline9PreloadRepairTraceIds = ({
  routes,
  newConnections,
  syntheticConnectionNames,
  fixedPreloadedObstacleRoutes,
  updatedPreloadedTraces,
}: {
  routes: HighDensityRoute[]
  newConnections: SimpleRouteConnection[]
  syntheticConnectionNames: ReadonlySet<string>
  fixedPreloadedObstacleRoutes: PreloadedHighDensityRoute[]
  updatedPreloadedTraces: SimplifiedPcbTrace[]
}): Pipeline9PreloadRepairTraceIds => {
  const collidingFixedTraceIds = new Set<string>()
  const preloadRepairTraceIds = Object.assign(new Set<string>(), {
    collidingFixedTraceIds,
  })
  const routeIndexByTraceId = getPipeline9RouteIndexByTraceId({
    routes,
    newConnections,
    syntheticConnectionNames,
  })
  const newRouteTraceIds = new Set<string>()
  for (const [traceId, routeIndex] of routeIndexByTraceId) {
    if (syntheticConnectionNames.has(routes[routeIndex]!.connectionName)) {
      preloadRepairTraceIds.add(traceId)
    } else {
      newRouteTraceIds.add(traceId)
    }
  }
  for (const fixedRoute of fixedPreloadedObstacleRoutes) {
    const originalTrace = updatedPreloadedTraces[fixedRoute.preloadedTraceIndex]
    if (!originalTrace) {
      throw new Error(
        `Pipeline9 fixed preload route has invalid trace index ${fixedRoute.preloadedTraceIndex}`,
      )
    }
    if (newRouteTraceIds.has(originalTrace.pcb_trace_id)) {
      collidingFixedTraceIds.add(originalTrace.pcb_trace_id)
    } else {
      preloadRepairTraceIds.add(originalTrace.pcb_trace_id)
    }
  }
  return preloadRepairTraceIds
}

/**
 * Gives the existing exact DRC portfolio ownership of only the preloaded
 * traces that participate in a remaining joint-output DRC error.
 */
export class Pipeline9JointDrcRepairSolver extends BaseSolver {
  readonly params: Pipeline9JointDrcRepairSolverParams
  readonly inputNewHdRoutes: HighDensityRoute[]
  readonly inputUpdatedPreloadedTraces: SimplifiedPcbTrace[]
  readonly movablePreloadedSections: MovablePreloadedSection[]
  readonly fixedPreloadedObstacleRoutes: PreloadedHighDensityRoute[]
  readonly syntheticConnectionNames: ReadonlySet<string>
  exactRepairSolver?: GlobalDrcBranchPortfolioSolver
  traceContactRepairSolver?: TraceContactRepairSolver
  private readonly traceContactGuard: TraceContactGuard
  private readonly traceContactInputHdRoutes: HighDensityRoute[]
  private exactRepairParams?: ConstructorParameters<
    typeof GlobalDrcBranchPortfolioSolver
  >[0]
  clearanceProjectionSolver?: Pipeline9ClearanceProjectionSolver
  private drcEvaluator?: DrcEvaluator
  private cachedReferenceDrcEvaluator?: DrcEvaluator
  private clearancePrecisionDrcEvaluator?: DrcEvaluator
  private clearancePrecisionIndexedDrcEvaluator?: DrcEvaluator
  private clearanceMarginDrcEvaluator?: ClearanceMarginDrcEvaluator
  private referenceDrcValidationCount = 0
  private referenceDrcFalseNegativeCount = 0
  private indexedDrcEvaluationCount = 0
  private indexedDrcCacheHitCount = 0
  private indexedDrcEvaluationTimeMs = 0
  private readonly indexedDrcCandidateCache = new Map<
    DrcCandidateKey,
    ReturnType<DrcEvaluator>
  >()
  private combinedOutput?: HighDensityRoute[]
  private preRegionalRepairRoutes?: HighDensityRoute[]
  currentPipelineStepIndex = 0
  private regionalB01Params?: ConstructorParameters<
    typeof Pipeline9RegionalB01RepairSolver
  >[0]
  private boundedRegionalParams?: ConstructorParameters<
    typeof Pipeline9BoundedRegionalRepairSolver
  >[0]
  private boundedRegionalRepairStartedAt?: number
  initialBoundedRegionalRepairSolver?: Pipeline9BoundedRegionalRepairSolver
  boardEdgeRepairSolver?: Pipeline9BoundedRegionalRepairSolver
  private initialBoundedRegionalRepairStartedAt?: number
  private initialBoundedRepairCandidate?: HighDensityRoute[]
  private readonly prioritizeConflictedRoutes: boolean
  readonly pipelineDef = [
    {
      solverName: "clearanceProjectionSolver",
      createSolver: (): BaseSolver => {
        if (!this.exactRepairParams) {
          throw new Error("Pipeline9 clearance projection is missing its input")
        }
        this.clearanceProjectionSolver = new Pipeline9ClearanceProjectionSolver(
          {
            originalSrj: {
              ...this.params.originalSrj,
              connections: [
                ...this.params.originalSrj.connections,
                ...this.params.newConnections,
                ...this.movablePreloadedSections.map((section) =>
                  createSyntheticConnection(section, this.params.layerCount),
                ),
              ],
            },
            routes: this.exactRepairParams.hdRoutes,
            fixedHdRoutes: this.fixedPreloadedObstacleRoutes,
            allowPartialRepair: this.fixedPreloadedObstacleRoutes.some(
              (route) => route.isFixed === true,
            ),
            drcEvaluator: this.cachedReferenceDrcEvaluator!,
          },
        )
        return this.clearanceProjectionSolver
      },
      onSolved: (): void => {},
    },
    {
      solverName: "initialBoundedRegionalRepairSolver",
      createSolver: (): BaseSolver => {
        if (!this.exactRepairParams || !this.cachedReferenceDrcEvaluator) {
          throw new Error(
            "Pipeline9 initial regional repair is missing its input",
          )
        }
        this.initialBoundedRegionalRepairStartedAt = performance.now()
        this.initialBoundedRegionalRepairSolver =
          new Pipeline9BoundedRegionalRepairSolver({
            connMap: this.params.connMap,
            originalSrj: {
              ...this.params.originalSrj,
              connections: [
                ...this.params.originalSrj.connections,
                ...this.params.newConnections,
              ],
            },
            routes:
              this.clearanceProjectionSolver?.getOutput() ??
              this.exactRepairParams.hdRoutes,
            viaHoleDiameter: this.params.defaultViaHoleDiameter,
            syntheticConnectionNames: this.syntheticConnectionNames,
            drcEvaluator: this.cachedReferenceDrcEvaluator,
            prioritizeConflictedRoutes: this.prioritizeConflictedRoutes,
            budget: getPipeline9BoundedRepairBudget(
              this.exactRepairParams.hdRoutes.length,
              this.stats.initialJointDrcIssueCount,
              this.params.effort,
            ),
          })
        return this.initialBoundedRegionalRepairSolver
      },
      onSolved: (): void => this.finishInitialBoundedRegionalRepair(),
    },
    {
      solverName: "exactRepairSolver",
      createSolver: (): BaseSolver => {
        if (!this.exactRepairParams) {
          throw new Error("Pipeline9 exact repair stage is missing its input")
        }
        this.exactRepairSolver = new GlobalDrcBranchPortfolioSolver({
          ...this.exactRepairParams,
          hdRoutes:
            this.initialBoundedRepairCandidate ??
            this.clearanceProjectionSolver?.getOutput() ??
            this.exactRepairParams.hdRoutes,
        })
        return this.exactRepairSolver
      },
      onSolved: (): void => this.finishExactRepair(),
    },
    {
      solverName: "regionalB01RepairSolver",
      createSolver: (): BaseSolver => {
        if (!this.regionalB01Params) {
          throw new Error("Pipeline9 regional B01 stage is missing its input")
        }
        this.regionalB01RepairSolver = new Pipeline9RegionalB01RepairSolver(
          this.regionalB01Params,
        )
        return this.regionalB01RepairSolver
      },
      onSolved: (): void => this.finishRegionalB01Repair(),
    },
    {
      solverName: "boundedRegionalRepairSolver",
      createSolver: (): BaseSolver => {
        if (!this.boundedRegionalParams) {
          throw new Error(
            "Pipeline9 bounded regional stage is missing its input",
          )
        }
        this.boundedRegionalRepairStartedAt = performance.now()
        this.boundedRegionalRepairSolver =
          new Pipeline9BoundedRegionalRepairSolver(this.boundedRegionalParams)
        return this.boundedRegionalRepairSolver
      },
      onSolved: (): void => this.finishBoundedRegionalRepair(),
    },
    {
      solverName: "repairResultSelectionSolver",
      createSolver: (): BaseSolver => {
        const bounded = this.boundedRegionalRepairSolver
        if (
          !bounded?.solved ||
          !this.preRegionalRepairRoutes ||
          !this.cachedReferenceDrcEvaluator ||
          !this.exactRepairParams
        ) {
          throw new Error(
            "Pipeline9 repair result selection is missing its inputs",
          )
        }
        this.repairResultSelectionSolver =
          new Pipeline9RepairResultSelectionSolver({
            regionalRepairRoutes: bounded.getResult().routes,
            preRegionalRepairRoutes: this.preRegionalRepairRoutes,
            traceContactGuard: this.traceContactGuard,
            drcEvaluator: this.cachedReferenceDrcEvaluator,
            traceContactRepairParams: {
              ...this.exactRepairParams,
              inputHdRoutes: this.traceContactInputHdRoutes,
            },
          })
        return this.repairResultSelectionSolver
      },
      onSolved: (): void => this.finishRepairResultSelection(),
    },
  ]
  boundedRegionalRepairSolver?: Pipeline9BoundedRegionalRepairSolver
  regionalB01RepairSolver?: Pipeline9RegionalB01RepairSolver
  repairResultSelectionSolver?: Pipeline9RepairResultSelectionSolver

  private cacheIndexedDrcResult(
    candidateKey: DrcCandidateKey,
    result: ReturnType<DrcEvaluator>,
  ): void {
    if (
      this.indexedDrcCandidateCache.size >= INDEXED_DRC_CANDIDATE_CACHE_SIZE
    ) {
      const oldestCandidateKey = this.indexedDrcCandidateCache
        .keys()
        .next().value
      if (oldestCandidateKey !== undefined) {
        this.indexedDrcCandidateCache.delete(oldestCandidateKey)
      }
    }
    this.indexedDrcCandidateCache.set(candidateKey, result)
  }

  constructor(params: Pipeline9JointDrcRepairSolverParams) {
    super()
    if (params.obstacles.some((obstacle) => obstacle.isNonPlatedHole)) {
      const holeClearance =
        params.originalSrj.minTraceToHoleEdgeClearance ?? 0.2
      params = {
        ...params,
        srj: { ...params.srj, minTraceToHoleEdgeClearance: holeClearance },
        originalSrj: {
          ...params.originalSrj,
          minTraceToHoleEdgeClearance: holeClearance,
        },
      }
    }
    this.params = params
    this.inputNewHdRoutes = params.newHdRoutes
    this.inputUpdatedPreloadedTraces = params.updatedPreloadedTraces

    const currentMutatedPreloadedTraces = params.updatedPreloadedTraces.filter(
      (trace) => params.mutatedPreloadedTraceIds.has(trace.pcb_trace_id),
    )
    // Repair candidates change copper geometry, but their connection metadata
    // and obstacle connectivity remain fixed throughout this solver's lifetime.
    const convertNewRoutes = createHdRoutesToSimplifiedPcbTracesConverter({
      connections: params.newConnections,
      originalConnections: params.originalSrj.connections,
      layerCount: params.layerCount,
      obstacles: params.obstacles,
      defaultViaHoleDiameter: params.defaultViaHoleDiameter,
      connMap: params.connMap,
    })
    const currentNewTraces = convertNewRoutes(params.newHdRoutes)
    const currentNewTraceIds = new Set(
      currentNewTraces.map((trace) => trace.pcb_trace_id),
    )
    const preparedCurrentOutput = preparePipeline9DrcRoutedTracesWithMetadata({
      originalPreloadedTraces: params.originalSrj.traces ?? [],
      mutatedPreloadedTraces: currentMutatedPreloadedTraces,
      newTraces: currentNewTraces,
    })
    const traceClearance =
      params.originalSrj.minTraceToPadEdgeClearance ??
      params.originalSrj.defaultObstacleMargin ??
      RELAXED_DRC_OPTIONS.traceClearance
    // The indexed engine applies one copper gap to both same-net and
    // different-net vias. Keep its search heuristic separate from the declared
    // electrical copper rule, which the reference evaluator and projection use.
    const viaClearance = RELAXED_DRC_OPTIONS.viaClearance
    const viaToPadClearance = getViaToPadClearance(params.originalSrj)
    const viaHoleClearance =
      params.originalSrj.minViaHoleEdgeToViaHoleEdgeClearance ??
      RELAXED_DRC_OPTIONS.viaClearance
    const hasNativePreloadedTraces =
      params.updatedPreloadedTraces.length > 0 ||
      (params.originalSrj.traces?.length ?? 0) > 0
    const hasFixedPreloadedTraces = params.updatedPreloadedTraces.some(
      (trace) => trace.isFixed === true,
    )
    const clearanceTolerance = hasFixedPreloadedTraces ? 1e-8 : undefined
    const evaluateInitialDrc = createPipeline9AutoroutingDrcEvaluator({
      clearanceTolerance,
      includeBoardClearance: true,
      inputSrj: params.originalSrj,
      srjWithPointPairs: params.srjWithPointPairs,
      drcOptions: { traceClearance, viaClearance: viaHoleClearance },
    })
    const baselineDrc = evaluateInitialDrc([])
    const baselineEvaluatedTraceIds = new Set(
      (params.originalSrj.traces ?? []).map((trace) => trace.pcb_trace_id),
    )
    const baselineErrors = addAutoroutingViaTraceIds({
      errors: baselineDrc.errors as unknown as Array<Record<string, unknown>>,
      circuitJson: baselineDrc.circuitJson,
      evaluatedTraceIds: baselineEvaluatedTraceIds,
    })
    const baselineErrorsWithCenters = addAutoroutingViaTraceIds({
      errors: baselineDrc.errorsWithCenters as unknown as Array<
        Record<string, unknown>
      >,
      circuitJson: baselineDrc.circuitJson,
      evaluatedTraceIds: baselineEvaluatedTraceIds,
    })
    const currentDrcResult = evaluateInitialDrc(
      preparedCurrentOutput.routedTraces,
    )
    const currentEvaluatedTraceIds = new Set(
      combinePreloadedAndRoutedTraces(
        params.originalSrj.traces ?? [],
        preparedCurrentOutput.routedTraces,
      ).map((trace) => trace.pcb_trace_id),
    )
    const currentErrors = addAutoroutingViaTraceIds({
      errors: currentDrcResult.errors as unknown as Array<
        Record<string, unknown>
      >,
      circuitJson: currentDrcResult.circuitJson,
      evaluatedTraceIds: currentEvaluatedTraceIds,
    })
    const currentErrorsWithCenters = addAutoroutingViaTraceIds({
      errors: currentDrcResult.errorsWithCenters as unknown as Array<
        Record<string, unknown>
      >,
      circuitJson: currentDrcResult.circuitJson,
      evaluatedTraceIds: currentEvaluatedTraceIds,
    })
    const currentDrc = {
      ...currentDrcResult,
      errors: filterPipeline9DrcErrorsAgainstBaseline({
        errors: currentErrors,
        baselineErrors,
        originalTraceIdByPreparedTraceId:
          preparedCurrentOutput.originalPreloadedTraceIdByPreparedTraceId,
      }),
      errorsWithCenters: filterPipeline9DrcErrorsAgainstBaseline({
        errors: currentErrorsWithCenters,
        baselineErrors: baselineErrorsWithCenters,
        originalTraceIdByPreparedTraceId:
          preparedCurrentOutput.originalPreloadedTraceIdByPreparedTraceId,
      }),
    }
    // Preserve the initial Circuit JSON repair order. An obstacle-only
    // handoff's incomplete result continues with fixed copper in its score.
    currentDrc.errors = prioritizeCircuitJsonDrcErrors(currentDrc.errors)
    currentDrc.errorsWithCenters = prioritizeCircuitJsonDrcErrors(
      currentDrc.errorsWithCenters,
    )
    const preparedTraceIdsInErrors = getTraceIdsFromDrcErrors({
      errors: currentDrc.errors as unknown as Array<Record<string, unknown>>,
      circuitJson: currentDrc.circuitJson,
    })
    const updatedPreloadedTraceById = new Map(
      params.updatedPreloadedTraces.map((trace) => [trace.pcb_trace_id, trace]),
    )
    const candidateMovablePreloadedTraceIds = new Set<string>()
    for (const preparedTraceId of preparedTraceIdsInErrors) {
      const explicitOriginalPreloadedTraceId =
        preparedCurrentOutput.originalPreloadedTraceIdByPreparedTraceId.get(
          preparedTraceId,
        )
      if (
        explicitOriginalPreloadedTraceId &&
        updatedPreloadedTraceById.has(explicitOriginalPreloadedTraceId)
      ) {
        candidateMovablePreloadedTraceIds.add(explicitOriginalPreloadedTraceId)
        continue
      }
      if (
        !currentNewTraceIds.has(preparedTraceId) &&
        updatedPreloadedTraceById.has(preparedTraceId)
      ) {
        candidateMovablePreloadedTraceIds.add(preparedTraceId)
      }
    }
    for (const traceId of getPipeline9PreloadedTraceIdsInInitialDrcRegions({
      errorsWithCenters: currentDrc.errorsWithCenters as unknown as Array<
        Record<string, unknown>
      >,
      traces: params.updatedPreloadedTraces,
      layerCount: params.layerCount,
      defaultViaDiameter: params.defaultViaDiameter,
      connMap: params.connMap,
    })) {
      candidateMovablePreloadedTraceIds.add(traceId)
    }

    // Through-obstacle connectivity belongs to the connected component
    // obstacle. Keep that primitive fixed and give exact repair ownership of
    // the ordinary copper sections anchored on either side of it.
    this.movablePreloadedSections = []
    for (const traceId of candidateMovablePreloadedTraceIds) {
      const trace = updatedPreloadedTraceById.get(traceId)
      if (!trace) {
        throw new Error(
          `Pipeline9 cannot find preloaded trace "${traceId}" selected for exact repair`,
        )
      }
      if (trace.isFixed) continue
      const traceIndex = params.updatedPreloadedTraces.findIndex(
        (updatedTrace) => updatedTrace.pcb_trace_id === traceId,
      )
      const sectionGroups = getPreloadedTraceSectionGroups({
        trace,
        traceIndex,
        layerCount: params.layerCount,
        defaultViaDiameter: params.defaultViaDiameter,
        connMap: params.connMap,
      })
      for (const [traceSectionIndex, sectionGroup] of sectionGroups.entries()) {
        const movableSectionIndex = this.movablePreloadedSections.length
        const syntheticConnectionName = `pipeline9_preloaded_drc_${movableSectionIndex}`
        this.movablePreloadedSections.push({
          originalTrace: trace,
          originalRoutePositionStart: sectionGroup.routePositionStart,
          originalRoutePositionEnd: sectionGroup.routePositionEnd,
          syntheticConnectionName,
          evaluationTraceId: `${trace.pcb_trace_id}__pipeline9_section_${traceSectionIndex}`,
          hdRoute: combinePreloadedTraceSectionGroup({
            trace,
            sectionGroup,
            syntheticConnectionName,
          }),
        })
      }
    }
    this.syntheticConnectionNames = new Set(
      this.movablePreloadedSections.map(
        (movableSection) => movableSection.syntheticConnectionName,
      ),
    )
    const movablePreloadedTraceIds = new Set(
      this.movablePreloadedSections.map(
        (movableSection) => movableSection.originalTrace.pcb_trace_id,
      ),
    )
    this.fixedPreloadedObstacleRoutes = params.updatedPreloadedTraces.flatMap(
      (trace, traceIndex) => {
        const fixedRoutes = convertPreloadedTraceToHdRoutes(
          trace,
          traceIndex,
          params.layerCount,
          params.defaultViaDiameter,
          params.connMap,
        ).map(
          (route): PreloadedHighDensityRoute => ({
            ...route,
            // Repair resolves SRJ aliases; private connectivity keys can collide.
            rootConnectionName: trace.connection_name,
          }),
        )
        if (!movablePreloadedTraceIds.has(trace.pcb_trace_id)) {
          return fixedRoutes
        }
        return fixedRoutes.filter((route) => {
          const routePosition = route.preloadedRoutePositionStart
          return (
            routePosition !== undefined &&
            trace.route[routePosition]?.route_type === "through_obstacle"
          )
        })
      },
    )
    const movableSectionIndexesByOriginalTraceId = new Map<string, number[]>()
    for (const [
      movableSectionIndex,
      movableSection,
    ] of this.movablePreloadedSections.entries()) {
      const originalTraceId = movableSection.originalTrace.pcb_trace_id
      const sectionIndexes =
        movableSectionIndexesByOriginalTraceId.get(originalTraceId) ?? []
      sectionIndexes.push(movableSectionIndex)
      movableSectionIndexesByOriginalTraceId.set(
        originalTraceId,
        sectionIndexes,
      )
    }
    for (const originalTraceIds of getPipeline9PreloadedViaPairTraceGroups({
      errors: currentDrc.errors as unknown as Array<Record<string, unknown>>,
      circuitJson: currentDrc.circuitJson,
      originalTraceIdByPreparedTraceId:
        preparedCurrentOutput.originalPreloadedTraceIdByPreparedTraceId,
    })) {
      const movableSectionIndexes = originalTraceIds
        .flatMap(
          (traceId) =>
            movableSectionIndexesByOriginalTraceId.get(traceId) ?? [],
        )
        .filter(
          (sectionIndex, index, sectionIndexes) =>
            sectionIndexes.indexOf(sectionIndex) === index,
        )
      if (movableSectionIndexes.length === 0) continue
      const movableSectionIndexSet = new Set(movableSectionIndexes)
      const mergedRoutes = mergePipeline9MovablePreloadedVias({
        routes: movableSectionIndexes.map(
          (movableSectionIndex) =>
            this.movablePreloadedSections[movableSectionIndex]!.hdRoute,
        ),
        otherHdRoutes: [
          ...params.newHdRoutes,
          ...this.fixedPreloadedObstacleRoutes,
          ...this.movablePreloadedSections.flatMap(
            (movableSection, movableSectionIndex) =>
              movableSectionIndexSet.has(movableSectionIndex)
                ? []
                : [movableSection.hdRoute],
          ),
        ],
        obstacles: params.obstacles,
        colorMap: params.colorMap,
        layerCount: params.layerCount,
        connMap: params.connMap,
      })
      for (
        let groupIndex = 0;
        groupIndex < movableSectionIndexes.length;
        groupIndex++
      ) {
        this.movablePreloadedSections[
          movableSectionIndexes[groupIndex]!
        ]!.hdRoute = mergedRoutes[groupIndex]!
      }
    }
    const repairRouteCount =
      params.newHdRoutes.length + this.movablePreloadedSections.length
    // Full-board evaluation cost grows with route count. Preserve the full
    // budget near convergence; bound work on large, heavily conflicted boards.
    const repairBudgetScale =
      currentDrc.errors.length >= 20 && repairRouteCount > 120
        ? Math.min(1, (120 * Math.max(1, params.effort)) / repairRouteCount)
        : 1
    // Hundreds of unresolved conflicts trigger repeated nearby-copper pair
    // checks. Reserve longer cleanup for boards closer to convergence.
    const pairwiseRepairBudgetScale =
      currentDrc.errors.length >= 200
        ? repairBudgetScale ** 2
        : repairBudgetScale
    const maxRepairIterations = Math.max(
      currentDrc.errors.length >= 200 ? 2 : 8,
      Math.floor(EXACT_REPAIR_MAX_ITERATIONS * pairwiseRepairBudgetScale),
    )
    const maxBroadRepairIterations = Math.max(
      currentDrc.errors.length >= 200 ? 1 : 4,
      Math.floor(EXACT_REPAIR_BROAD_MAX_ITERATIONS * pairwiseRepairBudgetScale),
    )
    const traceErrorCount: number = currentDrc.errors.filter(
      (error): boolean => error.type === "pcb_trace_error",
    ).length
    this.prioritizeConflictedRoutes =
      traceErrorCount > currentDrc.errors.length / 2
    this.stats = {
      initialJointDrcIssueCount: currentDrc.errors.length,
      baselineJointDrcIssueCount: baselineDrc.errors.length,
      initialJointDrcIssueCountByType: currentDrc.errors.reduce<
        Record<string, number>
      >((counts, error) => {
        const errorType = String(error.type ?? error.error_type ?? "unknown")
        counts[errorType] = (counts[errorType] ?? 0) + 1
        return counts
      }, {}),
      movablePreloadedTraceCount: movablePreloadedTraceIds.size,
      movablePreloadedSectionCount: this.movablePreloadedSections.length,
      exactRepairConfiguredMaxIterations: maxRepairIterations,
      exactRepairConfiguredViaInPadMaxIterations: maxRepairIterations,
      exactRepairConfiguredBroadMaxIterations: maxBroadRepairIterations,
    }

    this.traceContactInputHdRoutes = structuredClone([
      ...(params.originalNewHdRoutes ?? params.newHdRoutes),
      ...this.movablePreloadedSections.map((section) => section.hdRoute),
    ])
    this.traceContactGuard = new TraceContactGuard({
      srj: params.srjWithPointPairs as RepairSimpleRouteJson,
      inputRoutes: this.traceContactInputHdRoutes,
      connMap: params.connMap,
    })
    const initialCombinedRoutes = [
      ...params.newHdRoutes,
      ...this.movablePreloadedSections.map((section) => section.hdRoute),
    ]
    if (
      currentDrc.errors.length === 0 &&
      this.traceContactGuard.getNewContactPairs(initialCombinedRoutes)
        .length === 0
    ) {
      this.solved = true
      return
    }

    const movableOriginalTraceIds = new Set(
      this.movablePreloadedSections.map(
        (movableSection) => movableSection.originalTrace.pcb_trace_id,
      ),
    )
    const nonMovableMutatedPreloadedTraces =
      currentMutatedPreloadedTraces.filter(
        (trace) => !movableOriginalTraceIds.has(trace.pcb_trace_id),
      )
    const syntheticConnectionByName = new Map(
      this.movablePreloadedSections.map((movableSection) => [
        movableSection.syntheticConnectionName,
        createSyntheticConnection(movableSection, params.layerCount),
      ]),
    )
    // Preloaded copper is represented by fixed and synthetic HD routes in the
    // joint evaluator. Keeping it in the branch solver SRJ as well changes the
    // portfolio search state and double-counts the same geometry.
    const { traces: _preloadedTraces, ...srjWithoutPreloadedTraceObstacles } =
      params.srjWithPointPairs
    const extendedSrjWithPointPairs: SimpleRouteJson = {
      ...srjWithoutPreloadedTraceObstacles,
      connections: [
        ...params.srjWithPointPairs.connections,
        ...syntheticConnectionByName.values(),
      ],
    }
    const autoroutingDrcEngine = new AutoroutingDrcEngine(
      {
        ...extendedSrjWithPointPairs,
        obstacles: params.originalSrj.obstacles,
        minTraceWidth: params.originalSrj.minTraceWidth,
        minViaDiameter:
          params.originalSrj.minViaDiameter ?? params.defaultViaDiameter,
      } as RepairSimpleRouteJson,
      {
        connMap: params.connMap,
        traceClearance,
        viaClearance,
        viaToPadClearance,
        includeTraceViaOwnerMetadata: true,
        spatialCellSize:
          Math.max(
            params.defaultViaDiameter,
            params.originalSrj.minTraceWidth,
          ) + Math.max(traceClearance, viaClearance),
      },
    )
    const autoroutingBaselineDrcResult = autoroutingDrcEngine.evaluate(
      (params.originalSrj.traces ?? []) as RepairSimplifiedPcbTraces,
    )
    const autoroutingBaselineViaCircuitJson = getAutoroutingViaElements(
      params.originalSrj.traces ?? [],
    )
    const autoroutingBaselineDrc = {
      ...autoroutingBaselineDrcResult,
      errors: addAutoroutingViaTraceIds({
        errors: autoroutingBaselineDrcResult.errors,
        circuitJson: autoroutingBaselineViaCircuitJson,
        evaluatedTraceIds: baselineEvaluatedTraceIds,
      }),
      errorsWithCenters: addAutoroutingViaTraceIds({
        errors: autoroutingBaselineDrcResult.errorsWithCenters,
        circuitJson: autoroutingBaselineViaCircuitJson,
        evaluatedTraceIds: baselineEvaluatedTraceIds,
      }),
    }
    // Projection can reject B and return to A. Retain both exact evaluations
    // without keeping a portfolio's worth of full-board keys and errors.
    const referenceDrcCache = new Map<
      DrcCandidateKey,
      {
        result: NormalizedCandidateDrcResult
        prioritizeCircuitJsonErrors: boolean
      }
    >()
    const multilayerObstacles = params.obstacles.filter((obstacle) =>
      isExistingMultilayerObstacle(obstacle),
    )
    const connectedObstaclesByConnectionName = new Map<
      string,
      Map<string | undefined, ReadonlyArray<Obstacle>>
    >()
    const getConnectedMultilayerObstacles = (
      route: HighDensityRoute,
    ): ReadonlyArray<Obstacle> => {
      let byRoot = connectedObstaclesByConnectionName.get(route.connectionName)
      if (!byRoot) {
        byRoot = new Map()
        connectedObstaclesByConnectionName.set(route.connectionName, byRoot)
      }
      const cached = byRoot.get(route.rootConnectionName)
      if (cached) return cached
      // Candidate geometry changes, but the board's net connectivity does not.
      // Avoid rescanning every pad for every segment of every DRC proposal.
      const connected = multilayerObstacles.filter((obstacle) =>
        isObstacleConnectedToRoute(obstacle, route, params.connMap),
      )
      byRoot.set(route.rootConnectionName, connected)
      return connected
    }

    const prepareCandidateDrcInput = (
      evaluatedRoutes: HighDensityRoute[],
    ): PreparedCandidateDrcInput => {
      const evaluatedNewRoutes: HighDensityRoute[] = []
      const evaluatedPreloadedRouteByName = new Map<string, HighDensityRoute>()
      for (const route of evaluatedRoutes) {
        if (!this.syntheticConnectionNames.has(route.connectionName)) {
          evaluatedNewRoutes.push(route)
        } else if (!evaluatedPreloadedRouteByName.has(route.connectionName)) {
          // Duplicate logical names must retain their first matching fragment.
          evaluatedPreloadedRouteByName.set(route.connectionName, route)
        }
      }
      const evaluatedNewTraces = convertNewRoutes(evaluatedNewRoutes)
      const uniquelyNamedNewTraces = assignUniquePcbTraceIdsToNewTraces(
        evaluatedNewTraces,
        params.originalSrj.traces ?? [],
      )
      const replacedOriginalTraceIds = new Set<string>()
      const originalTraceIdByEvaluationTraceId = new Map<string, string>()
      const evaluatedMovablePreloadedTraces = this.movablePreloadedSections.map(
        (movableSection) => {
          const evaluatedRoute = evaluatedPreloadedRouteByName.get(
            movableSection.syntheticConnectionName,
          )
          if (!evaluatedRoute) {
            throw new Error(
              `Pipeline9 joint DRC repair lost preloaded section "${movableSection.syntheticConnectionName}"`,
            )
          }
          const originalTraceId = movableSection.originalTrace.pcb_trace_id
          originalTraceIdByEvaluationTraceId.set(
            movableSection.evaluationTraceId,
            originalTraceId,
          )
          const replacesOriginalTrace =
            !replacedOriginalTraceIds.has(originalTraceId)
          replacedOriginalTraceIds.add(originalTraceId)
          return {
            ...movableSection.originalTrace,
            pcb_trace_id: movableSection.evaluationTraceId,
            ...(replacesOriginalTrace
              ? { __replaces_pcb_trace_id: originalTraceId }
              : { __replaces_pcb_trace_id: undefined }),
            route: convertHdRouteToSimplifiedRoute(
              evaluatedRoute,
              params.layerCount,
              {
                defaultViaHoleDiameter: params.defaultViaHoleDiameter,
                connectedMultilayerObstacles:
                  getConnectedMultilayerObstacles(evaluatedRoute),
                connMap: params.connMap,
              },
            ),
          }
        },
      )
      const solverTraceIdByEvaluationTraceId = new Map<string, string>()
      for (
        let traceIndex = 0;
        traceIndex < evaluatedNewTraces.length;
        traceIndex++
      ) {
        solverTraceIdByEvaluationTraceId.set(
          uniquelyNamedNewTraces[traceIndex]!.pcb_trace_id,
          evaluatedNewTraces[traceIndex]!.pcb_trace_id,
        )
      }
      for (const movableSection of this.movablePreloadedSections) {
        solverTraceIdByEvaluationTraceId.set(
          movableSection.evaluationTraceId,
          `${movableSection.syntheticConnectionName}_0`,
        )
      }
      const movableTraceIds = new Set(solverTraceIdByEvaluationTraceId.values())
      const routedTraces = [
        ...nonMovableMutatedPreloadedTraces,
        ...evaluatedMovablePreloadedTraces,
        ...uniquelyNamedNewTraces,
      ]
      const evaluatedTraces = combinePreloadedAndRoutedTraces(
        params.originalSrj.traces ?? [],
        routedTraces,
      )
      return {
        evaluatedTraces,
        movableTraceIds,
        originalTraceIdByEvaluationTraceId,
        routedTraces,
        solverTraceIdByEvaluationTraceId,
      }
    }
    const normalizeCandidateDrcResult = ({
      errors,
      errorsWithCenters,
      circuitJson,
      movableTraceIds,
      solverTraceIdByEvaluationTraceId,
    }: {
      errors: Array<Record<string, unknown>>
      errorsWithCenters: Array<Record<string, unknown>>
      circuitJson: AnyCircuitElement[]
      movableTraceIds: ReadonlySet<string>
      solverTraceIdByEvaluationTraceId: ReadonlyMap<string, string>
    }): NormalizedCandidateDrcResult => {
      const remappedCircuitJson = circuitJson.map((element) => {
        if (
          !("pcb_trace_id" in element) ||
          typeof element.pcb_trace_id !== "string"
        )
          return element
        const solverTraceId = solverTraceIdByEvaluationTraceId.get(
          element.pcb_trace_id,
        )
        return solverTraceId
          ? { ...element, pcb_trace_id: solverTraceId }
          : element
      })
      return {
        errors: normalizePipeline9DrcErrorsForRepair({
          errors: remapDrcTraceIds(errors, solverTraceIdByEvaluationTraceId),
          circuitJson: remappedCircuitJson,
          newTraceIds: movableTraceIds,
        }),
        errorsWithCenters: normalizePipeline9DrcErrorsForRepair({
          errors: remapDrcTraceIds(
            errorsWithCenters,
            solverTraceIdByEvaluationTraceId,
          ),
          circuitJson: remappedCircuitJson,
          newTraceIds: movableTraceIds,
        }),
      }
    }

    // Candidate repairs change route geometry, not the declared connectivity.
    const connectivityMaps = {
      source: getConnectivityMapFromSimpleRouteJson(
        params.originalSrj === params.srjWithPointPairs
          ? params.originalSrj
          : {
              ...params.originalSrj,
              connections: [
                ...params.srjWithPointPairs.connections,
                ...params.originalSrj.connections,
              ],
            },
      ),
      route: getConnectivityMapFromSimpleRouteJson(params.srjWithPointPairs),
    }
    const evaluateCandidateDrc = createPipeline9AutoroutingDrcEvaluator({
      clearanceTolerance,
      includeBoardClearance: true,
      includeBoardClearanceMeasurements: true,
      includeMissingConnectionPorts: true,
      connectivityMaps,
      inputSrj: params.originalSrj,
      srjWithPointPairs: params.srjWithPointPairs,
      drcOptions: { traceClearance, viaClearance: viaHoleClearance },
    })
    const referenceDrcEvaluator = (
      { routes, hdRoutes }: Parameters<DrcEvaluator>[0],
      includeTraceContinuity = true,
    ): NormalizedCandidateDrcResult => {
      const evaluatedRoutes = routes ?? hdRoutes
      if (!evaluatedRoutes) {
        throw new Error("Pipeline9 reference DRC repair requires HD routes")
      }
      const candidateDrcInput = prepareCandidateDrcInput(evaluatedRoutes)
      const evaluatedDrc = evaluateCandidateDrc(
        candidateDrcInput.routedTraces,
        { includeTraceContinuity },
      )
      const evaluatedTraceIds = new Set(
        candidateDrcInput.evaluatedTraces.map((trace) => trace.pcb_trace_id),
      )
      const evaluatedErrors = addAutoroutingViaTraceIds({
        errors: evaluatedDrc.errors as unknown as Array<
          Record<string, unknown>
        >,
        circuitJson: evaluatedDrc.circuitJson,
        evaluatedTraceIds,
      })
      const evaluatedErrorsWithCenters = addAutoroutingViaTraceIds({
        errors: evaluatedDrc.errorsWithCenters as unknown as Array<
          Record<string, unknown>
        >,
        circuitJson: evaluatedDrc.circuitJson,
        evaluatedTraceIds,
      })
      const evaluatedNewErrors = filterPipeline9DrcErrorsAgainstBaseline({
        errors: evaluatedErrors,
        baselineErrors,
        originalTraceIdByPreparedTraceId:
          candidateDrcInput.originalTraceIdByEvaluationTraceId,
      })
      const evaluatedNewErrorsWithCenters =
        filterPipeline9DrcErrorsAgainstBaseline({
          errors: evaluatedErrorsWithCenters,
          baselineErrors: baselineErrorsWithCenters,
          originalTraceIdByPreparedTraceId:
            candidateDrcInput.originalTraceIdByEvaluationTraceId,
        })
      const prioritizeCircuitJsonErrors =
        hasNativePreloadedTraces ||
        !this.initialBoundedRegionalRepairSolver?.solved
      return normalizeCandidateDrcResult({
        errors: prioritizeCircuitJsonErrors
          ? prioritizeCircuitJsonDrcErrors(evaluatedNewErrors)
          : evaluatedNewErrors,
        errorsWithCenters: prioritizeCircuitJsonErrors
          ? prioritizeCircuitJsonDrcErrors(evaluatedNewErrorsWithCenters)
          : evaluatedNewErrorsWithCenters,
        circuitJson: evaluatedDrc.circuitJson,
        movableTraceIds: candidateDrcInput.movableTraceIds,
        solverTraceIdByEvaluationTraceId:
          candidateDrcInput.solverTraceIdByEvaluationTraceId,
      })
    }
    const cachedReferenceDrcEvaluator: DrcEvaluator = ({
      routes,
      hdRoutes,
    }) => {
      const evaluatedRoutes = routes ?? hdRoutes
      if (!evaluatedRoutes) {
        throw new Error("Pipeline9 cached reference DRC requires HD routes")
      }
      const candidateKey = JSON.stringify(evaluatedRoutes) as DrcCandidateKey
      const prioritizeCircuitJsonErrors =
        hasNativePreloadedTraces ||
        !this.initialBoundedRegionalRepairSolver?.solved
      const cachedResult = referenceDrcCache.get(candidateKey)
      if (
        cachedResult !== undefined &&
        (cachedResult.prioritizeCircuitJsonErrors ===
          prioritizeCircuitJsonErrors ||
          cachedResult.result.errors.length === 0)
      ) {
        // Zero means both Circuit JSON and fixed copper are clear, so it
        // remains valid when continuation starts considering both together.
        return cachedResult.result
      }
      this.referenceDrcValidationCount += 1
      const result = referenceDrcEvaluator({
        traces: [],
        routes: evaluatedRoutes,
        hdRoutes: evaluatedRoutes,
      })
      if (cachedResult === undefined && referenceDrcCache.size >= 2) {
        const oldestKey = referenceDrcCache.keys().next().value
        if (oldestKey !== undefined) referenceDrcCache.delete(oldestKey)
      }
      referenceDrcCache.set(candidateKey, {
        result,
        prioritizeCircuitJsonErrors,
      })
      return result
    }
    cachedReferenceDrcEvaluator.inputMode = "routes-only"
    this.cachedReferenceDrcEvaluator = cachedReferenceDrcEvaluator
    this.clearancePrecisionDrcEvaluator = ({
      routes,
      hdRoutes,
    }): ReturnType<DrcEvaluator> =>
      referenceDrcEvaluator({ traces: [], routes, hdRoutes }, false)
    const createMarginCircuitJson = (
      routes: HighDensityRoute[],
    ): AnyCircuitElement[] => {
      const candidateDrcInput = prepareCandidateDrcInput(routes)
      return convertToCircuitJson(
        params.srjWithPointPairs,
        candidateDrcInput.routedTraces,
        {
          minTraceWidth: params.originalSrj.minTraceWidth,
          minViaDiameter: params.originalSrj.minViaDiameter,
          originalSrj: params.originalSrj,
          includeOriginalConnections: true,
          connectivityMaps,
        },
      )
    }
    let marginOriginalCircuit:
      | { routes: HighDensityRoute[]; circuitJson: AnyCircuitElement[] }
      | undefined
    this.clearanceMarginDrcEvaluator = (
      routes,
      targets,
      originalRoutes,
    ): ReturnType<ClearanceMarginDrcEvaluator> => {
      if (marginOriginalCircuit?.routes !== originalRoutes) {
        marginOriginalCircuit = {
          routes: originalRoutes,
          circuitJson: createMarginCircuitJson(originalRoutes),
        }
      }
      return getPipeline9ClearanceMarginErrors({
        circuitJson: createMarginCircuitJson(routes),
        originalCircuitJson: marginOriginalCircuit.circuitJson,
        targets,
      })
    }
    this.clearancePrecisionIndexedDrcEvaluator = ({
      routes,
      hdRoutes,
    }): ReturnType<DrcEvaluator> => {
      const evaluatedRoutes = routes ?? hdRoutes
      if (!evaluatedRoutes) {
        throw new Error("Pipeline9 clearance ranking requires HD routes")
      }
      const candidateDrcInput = prepareCandidateDrcInput(evaluatedRoutes)
      // Ranking is private and must not populate the exact evaluator's cache
      // with results that have not undergone its reference-zero validation.
      return autoroutingDrcEngine.evaluate(
        candidateDrcInput.evaluatedTraces as RepairSimplifiedPcbTraces,
      )
    }

    const drcEvaluator: DrcEvaluator = ({ routes, hdRoutes }) => {
      const evaluatedRoutes = routes ?? hdRoutes
      if (!evaluatedRoutes) {
        throw new Error("Pipeline9 joint DRC repair requires HD routes")
      }
      const candidateKey = JSON.stringify(evaluatedRoutes) as DrcCandidateKey
      const cachedResult = this.indexedDrcCandidateCache.get(candidateKey)
      if (cachedResult !== undefined) {
        this.indexedDrcCacheHitCount += 1
        return cachedResult
      }
      const evaluationStartedAtMs = performance.now()
      this.indexedDrcEvaluationCount += 1
      const candidateDrcInput = prepareCandidateDrcInput(evaluatedRoutes)
      const evaluatedDrc = autoroutingDrcEngine.evaluate(
        candidateDrcInput.evaluatedTraces as RepairSimplifiedPcbTraces,
      )
      const viaCircuitJson = getAutoroutingViaElements(
        candidateDrcInput.evaluatedTraces,
      )
      const evaluatedTraceIds = new Set(
        candidateDrcInput.evaluatedTraces.map((trace) => trace.pcb_trace_id),
      )
      const evaluatedErrors = addAutoroutingViaTraceIds({
        errors: evaluatedDrc.errors as unknown as Array<
          Record<string, unknown>
        >,
        circuitJson: viaCircuitJson,
        evaluatedTraceIds,
      })
      const evaluatedErrorsWithCenters = addAutoroutingViaTraceIds({
        errors: evaluatedDrc.errorsWithCenters as unknown as Array<
          Record<string, unknown>
        >,
        circuitJson: viaCircuitJson,
        evaluatedTraceIds,
      })
      const evaluatedNewErrors = filterPipeline9DrcErrorsAgainstBaseline({
        errors: evaluatedErrors,
        baselineErrors: autoroutingBaselineDrc.errors as unknown as Array<
          Record<string, unknown>
        >,
        originalTraceIdByPreparedTraceId:
          candidateDrcInput.originalTraceIdByEvaluationTraceId,
      })
      const evaluatedNewErrorsWithCenters =
        filterPipeline9DrcErrorsAgainstBaseline({
          errors: evaluatedErrorsWithCenters,
          baselineErrors:
            autoroutingBaselineDrc.errorsWithCenters as unknown as Array<
              Record<string, unknown>
            >,
          originalTraceIdByPreparedTraceId:
            candidateDrcInput.originalTraceIdByEvaluationTraceId,
        })
      if (
        !hasNativePreloadedTraces &&
        this.initialBoundedRegionalRepairSolver?.solved
      ) {
        const fixedCopperErrors = filterPipeline9DrcErrorsAgainstBaseline({
          errors: evaluateCandidateDrc.evaluateFixedCopper(
            candidateDrcInput.evaluatedTraces,
          ),
          baselineErrors,
          originalTraceIdByPreparedTraceId:
            candidateDrcInput.originalTraceIdByEvaluationTraceId,
        })
        evaluatedNewErrors.push(...fixedCopperErrors)
        evaluatedNewErrorsWithCenters.push(...fixedCopperErrors)
      }
      if (evaluatedNewErrors.length === 0) {
        const validationCountBefore = this.referenceDrcValidationCount
        const referenceResult = cachedReferenceDrcEvaluator({
          traces: [],
          routes: evaluatedRoutes,
          hdRoutes: evaluatedRoutes,
        })
        const referenceErrors = Array.isArray(referenceResult)
          ? referenceResult
          : referenceResult.errors
        if (
          this.referenceDrcValidationCount > validationCountBefore &&
          referenceErrors.length > 0
        ) {
          this.referenceDrcFalseNegativeCount += 1
        }
        this.indexedDrcEvaluationTimeMs +=
          performance.now() - evaluationStartedAtMs
        this.cacheIndexedDrcResult(candidateKey, referenceResult)
        return referenceResult
      }
      const candidateDrcResult = normalizeCandidateDrcResult({
        errors: evaluatedNewErrors,
        errorsWithCenters: evaluatedNewErrorsWithCenters,
        circuitJson: viaCircuitJson,
        movableTraceIds: candidateDrcInput.movableTraceIds,
        solverTraceIdByEvaluationTraceId:
          candidateDrcInput.solverTraceIdByEvaluationTraceId,
      })
      this.indexedDrcEvaluationTimeMs +=
        performance.now() - evaluationStartedAtMs
      this.cacheIndexedDrcResult(candidateKey, candidateDrcResult)
      return candidateDrcResult
    }
    // Candidate preparation above supplies the exact SRJ and trace context.
    drcEvaluator.inputMode = "routes-only"
    this.drcEvaluator = drcEvaluator

    const referenceDrcGuard = canValidatePipeline9ReferenceCopper({
      originalSrj: params.originalSrj,
      connections: params.srjWithPointPairs.connections,
      hasNativePreloadedTraces,
    })
      ? createPipeline9ReferenceDrcGuard(cachedReferenceDrcEvaluator)
      : undefined

    this.exactRepairParams = {
      srj: extendedSrjWithPointPairs as RepairSimpleRouteJson,
      hdRoutes: [
        ...params.newHdRoutes,
        ...this.movablePreloadedSections.map(
          (movableSection) => movableSection.hdRoute,
        ),
      ],
      connMap: params.connMap,
      effort: params.effort,
      viaHoleDiameter: params.defaultViaHoleDiameter,
      drcEvaluator,
      referenceDrcEvaluator: referenceDrcGuard,
      viaInPadDrcEvaluator: drcEvaluator,
      maxIterations: maxRepairIterations,
      enableBroadFallback: false,
      enableLargeBoardBroadFallback: false,
      enableTargetedErrorSweep: true,
      enableTraceViaOwnerTargeting: true,
      enablePostSolveClearanceRelaxation: false,
      deferTraceContactGuard: true,
      prioritizeMultipleTraceContactRepair: true,
      enableSafeTraceLayerMoves: true,
      enableViaInPadLayerMoves: params.originalSrj.allowViaInPad ?? false,
      viaInPadMaxIterations: maxRepairIterations,
      broadMaxIterations: maxBroadRepairIterations,
      broadPassMultiplier: 3 * pairwiseRepairBudgetScale,
    }
    if (currentDrc.errors.length === 0) {
      this.combinedOutput = initialCombinedRoutes
      this.finishWithTraceContactCheck()
      return
    }
    // Defer raw preloads until final repair can represent their movable
    // sections as routes and the remaining copper as fixed obstacles.
    if (
      params.updatedPreloadedTraces.length > 0 ||
      (params.originalSrj.traces?.length ?? 0) > 0
    ) {
      this.pipelineDef.splice(1, 1)
    }
    if (
      !hasFixedPreloadedTraces &&
      (params.updatedPreloadedTraces.length > 0 ||
        !params.obstacles.some((obstacle) => obstacle.isNonPlatedHole))
    ) {
      this.currentPipelineStepIndex = 1
    }
    this.activeSubSolver =
      this.pipelineDef[this.currentPipelineStepIndex]!.createSolver()
    this.MAX_ITERATIONS = this.activeSubSolver.MAX_ITERATIONS + 1
  }

  override getSolverName(): string {
    return "Pipeline9JointDrcRepairSolver"
  }

  override _step(): void {
    if (this.boardEdgeRepairSolver) {
      const solver = this.boardEdgeRepairSolver
      solver.step()
      this.MAX_ITERATIONS = Math.max(
        this.MAX_ITERATIONS,
        this.iterations + solver.MAX_ITERATIONS - solver.iterations + 2,
      )
      if (solver.failed) {
        throw new Error(`Pipeline9 board-edge repair failed: ${solver.error}`)
      }
      if (solver.solved) this.finishBoardEdgeRepair(solver)
      return
    }
    if (this.traceContactRepairSolver) {
      const solver = this.traceContactRepairSolver
      solver.step()
      if (solver.failed)
        throw new Error(
          `Pipeline9 trace contact repair failed: ${solver.error}`,
        )
      if (!solver.solved) return
      this.combinedOutput = solver.getOutput()
      if (
        this.traceContactGuard.getNewContactPairs(this.combinedOutput).length >
        0
      ) {
        throw new Error("Pipeline9 trace contact repair published a new short")
      }
      this.stats = { ...this.stats, ...solver.stats }
      this.activeSubSolver = null
      this.startBoardEdgeRepair()
      return
    }
    const pipelineStepDef = this.pipelineDef[this.currentPipelineStepIndex]
    if (!pipelineStepDef) {
      this.solved = true
      return
    }
    if (this.activeSubSolver) {
      const child = this.activeSubSolver
      child.step()
      this.MAX_ITERATIONS = Math.max(
        this.MAX_ITERATIONS,
        this.iterations + child.MAX_ITERATIONS - child.iterations + 2,
      )
      if (child.failed) {
        this.failed = true
        this.error = child.error
        this.activeSubSolver = null
      } else if (child.solved) {
        pipelineStepDef.onSolved()
        if (this.boardEdgeRepairSolver) {
          this.activeSubSolver = this.boardEdgeRepairSolver
          return
        }
        if (this.traceContactRepairSolver) {
          this.activeSubSolver = this.traceContactRepairSolver
          return
        }
        this.activeSubSolver = null
        this.currentPipelineStepIndex++
      }
      return
    }
    this.activeSubSolver = pipelineStepDef.createSolver()
    this.MAX_ITERATIONS = Math.max(
      this.MAX_ITERATIONS,
      this.iterations + this.activeSubSolver.MAX_ITERATIONS + 2,
    )
  }

  computeProgress(): number {
    if (this.solved) return 1
    return Math.max(
      this.progress,
      (this.currentPipelineStepIndex + (this.activeSubSolver?.progress ?? 0)) /
        this.pipelineDef.length,
    )
  }

  getCurrentPhase(): string {
    if (this.boardEdgeRepairSolver && !this.solved)
      return "boardEdgeRepairSolver"
    return this.pipelineDef[this.currentPipelineStepIndex]?.solverName ?? "none"
  }

  private finishInitialBoundedRegionalRepair(): void {
    if (
      !this.initialBoundedRegionalRepairSolver?.solved ||
      this.initialBoundedRegionalRepairStartedAt === undefined ||
      !this.exactRepairParams ||
      !this.cachedReferenceDrcEvaluator
    ) {
      throw new Error("Pipeline9 initial regional repair is not complete")
    }
    const result = this.initialBoundedRegionalRepairSolver.getResult()
    this.stats = {
      ...this.stats,
      initialBoundedRegionalRepairAccepted: false,
      initialBoundedRegionalRepairAttemptedRegionCount:
        result.attemptedRegionCount,
      initialBoundedRegionalRepairAcceptedRegionCount:
        result.acceptedRegionCount,
      initialBoundedRegionalRepairCandidateAttemptCount:
        result.candidateAttemptCount,
      initialBoundedRegionalRepairPathSearchNodeCount:
        result.pathSearchNodeCount,
      initialBoundedRegionalRepairReferenceValidationCount:
        result.referenceValidationCount,
      initialBoundedRegionalRepairPublishedDrcIssueCount:
        result.publishedDrcIssueCount,
      initialBoundedRegionalRepairTimeMs:
        performance.now() - this.initialBoundedRegionalRepairStartedAt,
    }
    // Reuse physically validated partial work as an exact-search candidate.
    // The outer contact guard still compares the final result to its original
    // input, so this does not publish any newly introduced contacts.
    if (result.publishedDrcIssueCount !== 0) {
      if (
        result.publishedDrcIssueCount !== undefined &&
        result.initialDrcIssueCount !== undefined &&
        result.publishedDrcIssueCount < result.initialDrcIssueCount
      ) {
        const reference = this.cachedReferenceDrcEvaluator({
          traces: [],
          routes: result.routes,
          hdRoutes: result.routes,
        })
        const errors = Array.isArray(reference) ? reference : reference.errors
        if (errors.some((error) => error.drc_source === "fixed_copper")) {
          this.initialBoundedRepairCandidate = result.routes
        }
      }
      // Unresolved peer-copper errors can prevent partial publication, while
      // the exact stage can still finish the validated regional progress.
      const candidate =
        this.initialBoundedRegionalRepairSolver.getRepairCandidate()
      if (candidate) {
        const startingRoutes =
          this.initialBoundedRepairCandidate ??
          this.clearanceProjectionSolver?.getOutput() ??
          this.exactRepairParams.hdRoutes
        const startingReference = this.cachedReferenceDrcEvaluator({
          traces: [],
          routes: startingRoutes,
          hdRoutes: startingRoutes,
        })
        const candidateReference = this.cachedReferenceDrcEvaluator({
          traces: [],
          routes: candidate,
          hdRoutes: candidate,
        })
        const startingErrors = Array.isArray(startingReference)
          ? startingReference
          : startingReference.errors
        const candidateErrors = Array.isArray(candidateReference)
          ? candidateReference
          : candidateReference.errors
        if (candidateErrors.length < startingErrors.length) {
          this.initialBoundedRepairCandidate = candidate
        }
      }
      return
    }
    const reference = this.cachedReferenceDrcEvaluator({
      traces: [],
      routes: result.routes,
      hdRoutes: result.routes,
    })
    const errors = Array.isArray(reference) ? reference : reference.errors
    if (errors.length !== 0) {
      throw new Error(
        "Pipeline9 initial regional repair lost its zero-DRC validation",
      )
    }
    this.combinedOutput = result.routes
    this.stats = {
      ...this.stats,
      finalDrcIssueCount: 0,
      initialBoundedRegionalRepairAccepted: true,
      boundedRegionalRepairMaxRegions:
        this.initialBoundedRegionalRepairSolver.budget.maxRegions,
      boundedRegionalRepairMaxCandidateAttempts:
        this.initialBoundedRegionalRepairSolver.budget.maxCandidateAttempts,
      boundedRegionalRepairMaxPathSearchNodes:
        this.initialBoundedRegionalRepairSolver.budget.maxPathSearchNodes,
      boundedRegionalRepairAttemptedRegionCount: result.attemptedRegionCount,
      boundedRegionalRepairAcceptedRegionCount: result.acceptedRegionCount,
      boundedRegionalRepairCandidateAttemptCount: result.candidateAttemptCount,
      boundedRegionalRepairPathSearchNodeCount: result.pathSearchNodeCount,
      boundedRegionalRepairReferenceValidationCount:
        result.referenceValidationCount,
      boundedRegionalRepairRepaired: result.repaired,
      boundedRegionalRepairPublishedDrcIssueCount:
        result.publishedDrcIssueCount,
      initialBoundedRegionalRepairAddedViaCount: Math.max(
        0,
        result.routes.reduce((count, route) => count + route.vias.length, 0) -
          this.inputNewHdRoutes.reduce(
            (count, route) => count + route.vias.length,
            0,
          ),
      ),
      terminalEscapeCandidateCount: 0,
      terminalEscapeAcceptedCount: 0,
      regionalB01RepairAttempted: false,
      regionalB01RepairCandidateSearchCount: 0,
      regionalB01RepairCandidateSearchBudget: 0,
      clearancePrecisionCandidateCount: 0,
      clearancePrecisionCandidateValidationCount: 0,
      clearancePrecisionReferenceValidationCount: 0,
      clearancePrecisionRepaired: false,
      referenceDrcValidationCount: this.referenceDrcValidationCount,
      referenceDrcFalseNegativeCount: this.referenceDrcFalseNegativeCount,
      indexedDrcEvaluationCount: this.indexedDrcEvaluationCount,
      indexedDrcCacheHitCount: this.indexedDrcCacheHitCount,
      indexedDrcEvaluationTimeMs: this.indexedDrcEvaluationTimeMs,
      indexedDrcCandidateCacheSize: this.indexedDrcCandidateCache.size,
      indexedDrcCandidateCacheCapacity: INDEXED_DRC_CANDIDATE_CACHE_SIZE,
    }
    this.finishWithTraceContactCheck()
  }

  private finishExactRepair(): void {
    if (!this.exactRepairSolver) {
      throw new Error("Pipeline9 post-exact repair requires the exact solver")
    }
    let exactOutput = this.exactRepairSolver.getOutput()
    // The exact repair moves each route by itself and can pull a via that
    // branches of one net share apart into overlapping vias.
    const rejoinedOutput = rejoinPipeline9SharedVias(
      this.exactRepairSolver.inputHdRoutes,
      exactOutput,
    )
    if (
      rejoinedOutput.some((route, index) => route !== exactOutput[index]) &&
      getPipeline9DrcErrors(this.cachedReferenceDrcEvaluator!, rejoinedOutput)
        .length <=
        getPipeline9DrcErrors(this.cachedReferenceDrcEvaluator!, exactOutput)
          .length
    ) {
      exactOutput = rejoinedOutput
    }
    const exactIndexedDrcIssueCountStat =
      this.exactRepairSolver.stats.finalDrcIssueCount
    const exactIndexedDrcIssueCount =
      typeof exactIndexedDrcIssueCountStat === "number" &&
      Number.isFinite(exactIndexedDrcIssueCountStat) &&
      exactIndexedDrcIssueCountStat >= 0
        ? exactIndexedDrcIssueCountStat
        : undefined
    let postExactReferenceDrcIssueCount: number | undefined
    let clearancePrecisionCandidateCount = 0
    let clearancePrecisionCandidateValidationCount = 0
    let clearancePrecisionReferenceValidationCount = 0
    let clearancePrecisionRepaired = false
    // The indexed evaluator can retain conservative false positives after the
    // exact portfolio has produced a reference-clean result. Do not let later
    // heuristic repairs degrade an output already accepted by benchmark DRC.
    const exactReferenceDrcResult = this.cachedReferenceDrcEvaluator!({
      traces: [],
      routes: exactOutput,
      hdRoutes: exactOutput,
    })
    const exactReferenceDrcErrors = Array.isArray(exactReferenceDrcResult)
      ? exactReferenceDrcResult
      : exactReferenceDrcResult.errors
    postExactReferenceDrcIssueCount = exactReferenceDrcErrors.length
    if (exactReferenceDrcErrors.length > 0) {
      const precisionResult = applyPipeline9ClearancePrecisionRepairs({
        srj: this.params.srj,
        routes: exactOutput,
        newConnections: this.params.newConnections,
        syntheticConnectionNames: this.syntheticConnectionNames,
        connMap: this.params.connMap,
        indexedDrcEvaluator: this.clearancePrecisionIndexedDrcEvaluator!,
        candidateDrcEvaluator: this.clearancePrecisionDrcEvaluator!,
        marginDrcEvaluator: this.clearanceMarginDrcEvaluator!,
        drcEvaluator: this.cachedReferenceDrcEvaluator!,
        initialErrors: exactReferenceDrcErrors,
        initialErrorsWithCenters: Array.isArray(exactReferenceDrcResult)
          ? exactReferenceDrcResult
          : (exactReferenceDrcResult.errorsWithCenters ??
            exactReferenceDrcResult.errors),
      })
      clearancePrecisionCandidateCount = precisionResult.attemptedCandidateCount
      clearancePrecisionCandidateValidationCount =
        precisionResult.candidateValidationCount
      clearancePrecisionReferenceValidationCount =
        precisionResult.referenceValidationCount
      clearancePrecisionRepaired = precisionResult.repaired
      if (precisionResult.repaired) {
        exactOutput = precisionResult.routes
        postExactReferenceDrcIssueCount = 0
      }
    }
    if (postExactReferenceDrcIssueCount === 0) {
      this.combinedOutput = exactOutput
      this.stats = {
        ...this.stats,
        ...this.exactRepairSolver.stats,
        postExactIndexedDrcIssueCount: exactIndexedDrcIssueCount,
        postExactReferenceValidationAttempted: true,
        postExactReferenceDrcIssueCount: 0,
        postExactReferenceAccepted: true,
        clearancePrecisionCandidateCount,
        clearancePrecisionCandidateValidationCount,
        clearancePrecisionReferenceValidationCount,
        clearancePrecisionRepaired,
        boundedRegionalRepairMaxRegions: 0,
        boundedRegionalRepairMaxCandidateAttempts: 0,
        boundedRegionalRepairMaxPathSearchNodes: 0,
        boundedRegionalRepairAttemptedRegionCount: 0,
        boundedRegionalRepairAcceptedRegionCount: 0,
        boundedRegionalRepairCandidateAttemptCount: 0,
        boundedRegionalRepairPathSearchNodeCount: 0,
        boundedRegionalRepairReferenceValidationCount: 0,
        boundedRegionalRepairRepaired: false,
        boundedRegionalRepairTimeMs: 0,
        regionalB01RepairCandidateCount: 0,
        regionalB01RepairAcceptedCount: 0,
        regionalB01RepairFallbackCandidateCount: 0,
        regionalB01RepairCandidateSearchCount: 0,
        regionalB01RepairCandidateSearchBudget: 0,
        regionalB01RepairCandidateSearchBudgetExhausted: false,
        regionalB01RepairSafeTraceLayerSkippedForBudget: false,
        regionalB01RepairRemainingDrcIssueCount: 0,
        regionalB01RepairPreloadEligibleDrcIssueCount: 0,
        regionalB01RepairAttempted: false,
        regionalB01RepairTraceIdCount: 0,
        terminalEscapeCandidateCount: 0,
        terminalEscapeAcceptedCount: 0,
        referenceDrcValidationCount: this.referenceDrcValidationCount,
        referenceDrcFalseNegativeCount: this.referenceDrcFalseNegativeCount,
        indexedDrcEvaluationCount: this.indexedDrcEvaluationCount,
        indexedDrcCacheHitCount: this.indexedDrcCacheHitCount,
        indexedDrcEvaluationTimeMs: this.indexedDrcEvaluationTimeMs,
        indexedDrcCandidateCacheSize: this.indexedDrcCandidateCache.size,
        indexedDrcCandidateCacheCapacity: INDEXED_DRC_CANDIDATE_CACHE_SIZE,
      }
      this.finishWithTraceContactCheck()
      return
    }
    const terminalEscapeResult = applyPipeline9TerminalEscapeRelocations({
      srj: this.params.srj,
      originalSrj: this.params.originalSrj,
      routes: exactOutput,
      newConnections: this.params.newConnections,
      syntheticConnectionNames: this.syntheticConnectionNames,
      drcEvaluator: this.drcEvaluator!,
      effort: this.params.effort,
    })
    const preloadRepairTraceIds = getPipeline9PreloadRepairTraceIds({
      routes: terminalEscapeResult.routes,
      newConnections: this.params.newConnections,
      syntheticConnectionNames: this.syntheticConnectionNames,
      fixedPreloadedObstacleRoutes: this.fixedPreloadedObstacleRoutes,
      updatedPreloadedTraces: this.params.updatedPreloadedTraces,
    })
    this.preRegionalRepairRoutes = structuredClone(terminalEscapeResult.routes)
    this.regionalB01Params = {
      srj: this.params.srj,
      routes: terminalEscapeResult.routes,
      fixedObstacleRoutes: this.fixedPreloadedObstacleRoutes,
      newConnections: this.params.newConnections,
      syntheticConnectionNames: this.syntheticConnectionNames,
      drcEvaluator: this.drcEvaluator!,
      initialErrors: terminalEscapeResult.remainingErrors,
      allowTracePairRepair: true,
      preloadRepairTraceIds,
      connMap: this.params.connMap,
      colorMap: this.params.colorMap,
      viaDiameter: this.params.defaultViaDiameter,
      traceWidth: this.params.srj.minTraceWidth,
      obstacleMargin:
        this.params.srj.defaultObstacleMargin ??
        this.params.srj.minTraceToPadEdgeClearance ??
        0.15,
      effort: this.params.effort,
    }
    this.stats = {
      ...this.stats,
      ...this.exactRepairSolver.stats,
      postExactIndexedDrcIssueCount: exactIndexedDrcIssueCount,
      postExactReferenceValidationAttempted: true,
      postExactReferenceDrcIssueCount,
      postExactReferenceAccepted: false,
      clearancePrecisionCandidateCount,
      clearancePrecisionCandidateValidationCount,
      clearancePrecisionReferenceValidationCount,
      clearancePrecisionRepaired,
      regionalB01RepairTraceIdCount:
        preloadRepairTraceIds.size +
        (preloadRepairTraceIds.collidingFixedTraceIds?.size ?? 0),
      terminalEscapeCandidateCount:
        terminalEscapeResult.attemptedCandidateCount,
      terminalEscapeAcceptedCount: terminalEscapeResult.acceptedCandidateCount,
    }
  }

  private finishRegionalB01Repair(): void {
    if (!this.regionalB01RepairSolver?.solved) {
      throw new Error(
        "Pipeline9 regional B01 stage must solve before completion",
      )
    }
    const regionalB01RepairResult = this.regionalB01RepairSolver.getResult()
    const regionalReference = this.cachedReferenceDrcEvaluator!({
      traces: [],
      routes: regionalB01RepairResult.routes,
      hdRoutes: regionalB01RepairResult.routes,
    })
    const regionalRepairBudget = getPipeline9BoundedRepairBudget(
      regionalB01RepairResult.routes.length,
      (Array.isArray(regionalReference)
        ? regionalReference
        : regionalReference.errors
      ).length,
      this.params.effort,
    )
    // Movable preloaded sections are already in the repair routes. Keep only
    // the remaining earlier copper fixed, with its original net and drill span.
    this.boundedRegionalParams = {
      connMap: this.params.connMap,
      originalSrj: {
        ...this.params.originalSrj,
        traces: undefined,
        connections: [
          ...this.params.originalSrj.connections,
          ...this.params.newConnections,
          ...this.movablePreloadedSections.map((section) =>
            createSyntheticConnection(section, this.params.layerCount),
          ),
        ],
      },
      routes: regionalB01RepairResult.routes,
      fixedHdRoutes: this.fixedPreloadedObstacleRoutes,
      viaHoleDiameter: this.params.defaultViaHoleDiameter,
      syntheticConnectionNames: this.syntheticConnectionNames,
      drcEvaluator: this.cachedReferenceDrcEvaluator!,
      budget: regionalRepairBudget,
    }
  }

  private finishBoundedRegionalRepair(): void {
    if (
      !this.boundedRegionalRepairSolver?.solved ||
      !this.regionalB01RepairSolver?.solved ||
      !this.boundedRegionalParams?.budget ||
      this.boundedRegionalRepairStartedAt === undefined
    ) {
      throw new Error(
        "Pipeline9 bounded regional stage is missing its completed inputs",
      )
    }
    const regionalB01RepairResult = this.regionalB01RepairSolver.getResult()
    const boundedRegionalRepairResult =
      this.boundedRegionalRepairSolver.getResult()
    const regionalRepairBudget = this.boundedRegionalParams.budget
    this.stats = {
      ...this.stats,
      boundedRegionalRepairMaxRegions: regionalRepairBudget.maxRegions,
      boundedRegionalRepairMaxCandidateAttempts:
        regionalRepairBudget.maxCandidateAttempts,
      boundedRegionalRepairMaxPathSearchNodes:
        regionalRepairBudget.maxPathSearchNodes,
      boundedRegionalRepairAttemptedRegionCount:
        boundedRegionalRepairResult.attemptedRegionCount,
      boundedRegionalRepairAcceptedRegionCount:
        boundedRegionalRepairResult.acceptedRegionCount,
      boundedRegionalRepairCandidateAttemptCount:
        boundedRegionalRepairResult.candidateAttemptCount,
      boundedRegionalRepairPathSearchNodeCount:
        boundedRegionalRepairResult.pathSearchNodeCount,
      boundedRegionalRepairReferenceValidationCount:
        boundedRegionalRepairResult.referenceValidationCount,
      boundedRegionalRepairRepaired: boundedRegionalRepairResult.repaired,
      boundedRegionalRepairPublishedDrcIssueCount:
        boundedRegionalRepairResult.publishedDrcIssueCount,
      boundedRegionalRepairTimeMs:
        performance.now() - this.boundedRegionalRepairStartedAt,
      regionalB01RepairCandidateCount:
        regionalB01RepairResult.attemptedCandidateCount,
      regionalB01RepairAcceptedCount:
        regionalB01RepairResult.acceptedCandidateCount,
      regionalB01RepairFallbackCandidateCount:
        regionalB01RepairResult.fallbackCandidateCount,
      regionalB01RepairCandidateSearchCount:
        regionalB01RepairResult.candidateSearchCount,
      regionalB01RepairCandidateSearchBudget:
        regionalB01RepairResult.candidateSearchBudget,
      regionalB01RepairCandidateSearchBudgetExhausted:
        regionalB01RepairResult.candidateSearchBudgetExhausted,
      regionalB01RepairSafeTraceLayerSkippedForBudget:
        regionalB01RepairResult.safeTraceLayerRepairSkippedForBudget,
      regionalB01RepairRemainingDrcIssueCount:
        regionalB01RepairResult.remainingDrcIssueCount,
      regionalB01RepairPreloadEligibleDrcIssueCount:
        regionalB01RepairResult.preloadEligibleDrcIssueCount,
      regionalB01RepairAttempted:
        regionalB01RepairResult.preloadRepairAttempted,
      referenceDrcValidationCount: this.referenceDrcValidationCount,
      referenceDrcFalseNegativeCount: this.referenceDrcFalseNegativeCount,
      indexedDrcEvaluationCount: this.indexedDrcEvaluationCount,
      indexedDrcCacheHitCount: this.indexedDrcCacheHitCount,
      indexedDrcEvaluationTimeMs: this.indexedDrcEvaluationTimeMs,
      indexedDrcCandidateCacheSize: this.indexedDrcCandidateCache.size,
      indexedDrcCandidateCacheCapacity: INDEXED_DRC_CANDIDATE_CACHE_SIZE,
    }
  }

  private finishRepairResultSelection(): void {
    const selection = this.repairResultSelectionSolver
    if (!selection?.solved) {
      throw new Error(
        "Pipeline9 repair result selection must solve before publishing",
      )
    }
    this.combinedOutput = selection.getOutput()
    this.stats = { ...this.stats, ...selection.stats }
    this.finishWithTraceContactCheck()
  }

  private finishWithTraceContactCheck(): void {
    if (!this.combinedOutput || !this.exactRepairParams) {
      throw new Error(
        "Pipeline9 final trace contact check is missing repair state",
      )
    }
    const contacts = this.traceContactGuard.getNewContactPairs(
      this.combinedOutput,
    )
    if (contacts.length === 0) {
      this.startBoardEdgeRepair()
      return
    }
    this.traceContactRepairSolver = new TraceContactRepairSolver({
      ...this.exactRepairParams,
      hdRoutes: this.combinedOutput,
      inputHdRoutes: this.traceContactInputHdRoutes,
      tracePairDrcEvaluator: this.cachedReferenceDrcEvaluator!,
      deferTraceContactGuard: false,
    })
    this.activeSubSolver = this.traceContactRepairSolver
    this.MAX_ITERATIONS += this.traceContactRepairSolver.MAX_ITERATIONS
  }

  private startBoardEdgeRepair(): void {
    const { originalSrj, newConnections, defaultViaHoleDiameter, connMap } =
      this.params
    const routes = this.combinedOutput
    const drcEvaluator = this.cachedReferenceDrcEvaluator
    if (
      !routes ||
      !drcEvaluator ||
      !originalSrj.outline?.length ||
      (originalSrj.minBoardEdgeClearance ?? 0) <= 0 ||
      originalSrj.traces?.length
    ) {
      this.solved = true
      return
    }
    // Reopen a region only when its surviving route needs both an outline
    // correction and a copper clearance repair.
    const errors = getPipeline9DrcErrors(drcEvaluator, routes)
    const edgeTraceIds = new Set(
      errors.flatMap((error) =>
        typeof error.minimum_board_edge_clearance === "number" &&
        typeof error.pcb_trace_id === "string"
          ? [error.pcb_trace_id]
          : [],
      ),
    )
    const needsCoordinatedRepair = errors.some(
      (error) =>
        error.type === "pcb_trace_error" &&
        error.minimum_board_edge_clearance === undefined &&
        typeof error.pcb_trace_id === "string" &&
        edgeTraceIds.has(error.pcb_trace_id),
    )
    if (!needsCoordinatedRepair) {
      this.solved = true
      return
    }
    // Joint clearance projection retains more room to exchange lanes than
    // the later independent repairs. Keep it as a separate candidate.
    const searchRoutes =
      this.initialBoundedRegionalRepairSolver?.params.routes ?? routes
    const solver = new Pipeline9BoundedRegionalRepairSolver({
      originalSrj: {
        ...originalSrj,
        connections: [...originalSrj.connections, ...newConnections],
      },
      routes: searchRoutes,
      connMap,
      viaHoleDiameter: defaultViaHoleDiameter,
      syntheticConnectionNames: this.syntheticConnectionNames,
      prioritizeConflictedRoutes: this.prioritizeConflictedRoutes,
      drcEvaluator,
      budget: getPipeline9BoundedRepairBudget(
        routes.length,
        errors.length,
        this.params.effort,
      ),
      useBoardEdgeClearanceSearch: true,
    })
    this.boardEdgeRepairSolver = solver
    this.activeSubSolver = solver
    this.MAX_ITERATIONS += solver.MAX_ITERATIONS
  }

  private finishBoardEdgeRepair(
    solver: Pipeline9BoundedRegionalRepairSolver,
  ): void {
    const { routes, publishedDrcIssueCount, pathSearchNodeCount } =
      solver.getResult()
    const accepted =
      publishedDrcIssueCount === 0 &&
      this.traceContactGuard.getNewContactPairs(routes).length === 0
    this.stats.boardEdgeRepairAccepted = accepted
    this.stats.boardEdgeRepairPathSearchNodeCount = pathSearchNodeCount
    if (accepted) {
      const previousViaCount = this.getCombinedOutput().reduce(
        (count, route) => count + route.vias.length,
        0,
      )
      this.stats.boardEdgeRepairAddedViaCount =
        routes.reduce((count, route) => count + route.vias.length, 0) -
        previousViaCount
      this.combinedOutput = routes
    }
    this.activeSubSolver = null
    this.solved = true
  }

  private getCombinedOutput(): HighDensityRoute[] {
    return (
      this.combinedOutput ??
      this.exactRepairSolver?.getOutput() ??
      this.inputNewHdRoutes
    )
  }

  getOutput(): HighDensityRoute[] {
    return this.getCombinedOutput().filter(
      (route) => !this.syntheticConnectionNames.has(route.connectionName),
    )
  }

  getUpdatedPreloadedTraces(): SimplifiedPcbTrace[] {
    const outputRouteByConnectionName = new Map(
      this.getCombinedOutput().map((route) => [route.connectionName, route]),
    )
    const repairedSectionsByOriginalTraceId = new Map<
      string,
      Array<{
        routePositionStart: number
        routePositionEnd: number
        route: SimplifiedPcbTrace["route"]
      }>
    >()
    for (const movableSection of this.movablePreloadedSections) {
      const outputRoute = outputRouteByConnectionName.get(
        movableSection.syntheticConnectionName,
      )
      if (!outputRoute) {
        throw new Error(
          `Pipeline9 joint DRC repair output is missing "${movableSection.syntheticConnectionName}"`,
        )
      }
      const originalTraceId = movableSection.originalTrace.pcb_trace_id
      const repairedSections =
        repairedSectionsByOriginalTraceId.get(originalTraceId) ?? []
      repairedSections.push({
        routePositionStart: movableSection.originalRoutePositionStart,
        routePositionEnd: movableSection.originalRoutePositionEnd,
        route: convertHdRouteToSimplifiedRoute(
          outputRoute,
          this.params.layerCount,
          {
            defaultViaHoleDiameter: this.params.defaultViaHoleDiameter,
            obstacles: this.params.obstacles,
            connMap: this.params.connMap,
          },
        ),
      })
      repairedSectionsByOriginalTraceId.set(originalTraceId, repairedSections)
    }
    const repairedTraceById = new Map(
      [...repairedSectionsByOriginalTraceId].map(
        ([originalTraceId, repairedSections]) => {
          const originalTrace = this.inputUpdatedPreloadedTraces.find(
            (trace) => trace.pcb_trace_id === originalTraceId,
          )
          if (!originalTrace) {
            throw new Error(
              `Pipeline9 cannot find preloaded trace "${originalTraceId}" while rebuilding repaired sections`,
            )
          }
          return [
            originalTraceId,
            rebuildPreloadedTraceFromSections({
              originalTrace,
              repairedSections,
            }),
          ] as const
        },
      ),
    )
    return this.inputUpdatedPreloadedTraces.map(
      (trace) => repairedTraceById.get(trace.pcb_trace_id) ?? trace,
    )
  }

  getMutatedPreloadedTraces(): SimplifiedPcbTrace[] {
    const mutatedTraceIds = new Set([
      ...this.params.mutatedPreloadedTraceIds,
      ...this.movablePreloadedSections.map(
        (movableSection) => movableSection.originalTrace.pcb_trace_id,
      ),
    ])
    return this.getUpdatedPreloadedTraces().filter((trace) =>
      mutatedTraceIds.has(trace.pcb_trace_id),
    )
  }

  override visualize(): GraphicsObject {
    return this.exactRepairSolver?.visualize() ?? {}
  }
}
