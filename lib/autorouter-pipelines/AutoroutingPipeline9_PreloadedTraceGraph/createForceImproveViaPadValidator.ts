import { pointToBoxDistance } from "@tscircuit/math-utils"
import type { AnyCircuitElement, PcbVia } from "circuit-json"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { getViaLayers } from "high-density-repair03/lib"
import { isObstacleConnectedToRoute } from "lib/solvers/TraceWidthSolver/isObstacleConnectedToRoute"
import type {
  Obstacle,
  SimpleRouteConnection,
  SimpleRouteJson,
} from "lib/types"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import {
  compileTraceClearanceObstacle,
  getTraceObstacleClearance,
  type IndexedObstacle,
} from "lib/utils/autorouting-drc/createTraceObstacleClearanceEvaluator"
import { createViaPadClearanceEvaluator } from "lib/utils/autorouting-drc/createViaPadClearanceEvaluator"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { createDrcConnectivityMap } from "lib/utils/createDrcConnectivityMap"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { isExistingMultilayerObstacle } from "lib/utils/isExistingMultilayerObstacle"
import { type LayerName, mapZToLayerName } from "lib/utils/mapZToLayerName"
import {
  expandSameNetLocalIndexes,
  measureFixedPeerShortfall,
  measureForceImprovePeerShortfall,
  measureSiblingPeerShortfall,
  type PeerCopperShortfallContext,
} from "./measureForceImprovePeerShortfall"

type ViaPadViolationKey = string

type OverlapSeverityProfile = {
  maxOverlap: number
  maxSeverity: number
}

type NodeOverlapSummary = {
  maxOverlap: number
  totalOverlap: number
}

type RoutePointWithMetadata = HighDensityRoute["route"][number] & {
  rootConnectionName?: string
}

type DeclaredConnection = SimpleRouteJson["connections"][number] & {
  source_trace_id?: string
}

type RouteViaExtractionContext = {
  inputSrj: SimpleRouteJson
  defaultViaDiameter: number
  defaultViaHoleDiameter: number
  padConnectivityMap: ConnectivityMap
  multilayerObstaclesByRouteIndex: ReadonlyArray<ReadonlyArray<Obstacle>>
}

type PreparedViaPadEvaluation = {
  inputSrj: SimpleRouteJson
  peerClearance: number
  compiledPadsById: ReadonlyMap<string, IndexedObstacle>
  evaluateCandidateViaPads: ReturnType<typeof createViaPadClearanceEvaluator>
  evaluateBaselineViaPads: ReturnType<typeof createViaPadClearanceEvaluator>
  padConnectivityMap: ConnectivityMap
  extractionContext: RouteViaExtractionContext
}

type OverlapEscapeGroupCheck = {
  netLocals: ReadonlySet<number>
  rawSeedLocals: ReadonlySet<number>
  originalMoved: ReadonlyMap<string, OverlapSeverityProfile>
  candidateMoved: ReadonlyMap<string, OverlapSeverityProfile>
  safeEscapeCandidate: boolean
}

export type ForceImproveViaPadValidatorContext = {
  inputSrj: SimpleRouteJson
  staticCircuitJson: AnyCircuitElement[]
  representedPadObstacleIndexes: ReadonlySet<number>
  hdRoutes: ReadonlyArray<HighDensityRoute>
  fixedHdRoutes: ReadonlyArray<HighDensityRoute>
  nodeWithPortPoints: ReadonlyArray<NodeWithPortPoints>
}

export type ForceImproveViaPadSample = {
  routeIndexes: ReadonlyArray<number>
  originalRoutes: ReadonlyArray<HighDensityRoute>
  candidateRoutes: ReadonlyArray<HighDensityRoute>
  fixedRoutes: ReadonlyArray<HighDensityRoute>
  worsensFixedViaClearance: (routes: HighDensityRoute[]) => boolean
}

export type ForceImproveViaPadResolver = (
  sample: ForceImproveViaPadSample,
) => ReadonlyArray<HighDensityRoute> | undefined

// HighDensityForceImproveSolver quantizes vertices to a 0.001 mm grid.
const GRID_ROUNDING_TOLERANCE = 0.001 + 1e-6
const COLOCATED_POINT_EPSILON = 1e-6
const MST_CONNECTION_PATTERN = /^(.+)_mst\d+$/
const EMPTY_OVERLAP_PROFILE: OverlapSeverityProfile = {
  maxOverlap: 0,
  maxSeverity: 0,
}

const getRouteOwnerId = (routeIndex: number): string => {
  const prefix = "__force_route_"
  const suffix = "__"
  return `${prefix}${routeIndex}${suffix}`
}

const collectNonEmptyStrings = (
  values: ReadonlyArray<string | undefined>,
): string[] => {
  const unique = new Set<string>()
  for (const value of values) {
    if (typeof value === "string" && value.length > 0) {
      unique.add(value)
    }
  }
  return [...unique]
}

const splitConstituentConnectionNames = (connectionName: string): string[] => {
  const mstMatch = MST_CONNECTION_PATTERN.exec(connectionName)
  const baseName = mstMatch ? mstMatch[1]! : connectionName
  return collectNonEmptyStrings([baseName, ...baseName.split("__")])
}

const synthesizeRouteConnection = (
  route: HighDensityRoute,
  layerCount: number,
): SimpleRouteConnection | undefined => {
  const start = route.route[0]
  const end = route.route.at(-1)
  if (!start || !end) return undefined
  const startPortId = start.pcb_port_id ?? route.startPcbPortId
  const endPortId = end.pcb_port_id ?? route.endPcbPortId
  return {
    name: route.connectionName,
    rootConnectionName: route.rootConnectionName,
    __rootConnectionNames: splitConstituentConnectionNames(
      route.connectionName,
    ),
    pointsToConnect: [
      {
        x: start.x,
        y: start.y,
        layer: mapZToLayerName(start.z, layerCount),
        ...(startPortId ? { pcb_port_id: startPortId } : {}),
      },
      {
        x: end.x,
        y: end.y,
        layer: mapZToLayerName(end.z, layerCount),
        ...(endPortId ? { pcb_port_id: endPortId } : {}),
      },
    ],
  }
}

const buildSynthesizedSrjForRoutes = (
  inputSrj: SimpleRouteJson,
  allRoutes: ReadonlyArray<HighDensityRoute>,
): SimpleRouteJson => {
  const existingNames = new Set(
    inputSrj.connections.map((connection) => connection.name),
  )
  const synthesized: SimpleRouteConnection[] = []
  for (const route of allRoutes) {
    if (existingNames.has(route.connectionName)) continue
    const connection = synthesizeRouteConnection(route, inputSrj.layerCount)
    if (!connection) continue
    existingNames.add(connection.name)
    synthesized.push(connection)
  }
  return {
    ...inputSrj,
    connections: [...inputSrj.connections, ...synthesized],
  }
}

const resolveSourceComponentPadId = (
  obstacle: Obstacle,
): string | undefined => {
  const metadata = obstacle.circuitJsonMetadata
  if (!metadata) return undefined
  const componentName = metadata.source_component_name
  const portName = metadata.source_port_name
  if (!componentName || !portName) return undefined
  if (obstacle.obstacleId) return obstacle.obstacleId
  return `${componentName}.${portName}`
}

const getExplicitObstaclePadIds = (
  obstacle: Obstacle,
  obstacleIndex: number,
): string[] => {
  const metadata = obstacle.circuitJsonMetadata
  if (!metadata) return []
  const componentPadId = resolveSourceComponentPadId(obstacle)
  const smtPadId = metadata.pcb_smtpad_id ?? componentPadId
  const platedHoleId = metadata.pcb_plated_hole_id ?? metadata.pcb_via_id
  const explicitIds = collectNonEmptyStrings([smtPadId, platedHoleId])
  const fragmentIds = explicitIds.map(
    (padId) => `${padId}_fragment_${obstacleIndex}`,
  )
  return [...explicitIds, ...fragmentIds]
}

const addRepresentedObstacleConnections = (
  connMap: ConnectivityMap,
  context: Pick<
    ForceImproveViaPadValidatorContext,
    "inputSrj" | "representedPadObstacleIndexes"
  >,
): void => {
  for (const obstacleIndex of context.representedPadObstacleIndexes) {
    const obstacle = context.inputSrj.obstacles[obstacleIndex]!
    if (obstacle.connectedTo.length === 0) continue
    const explicitAndFragmentIds = getExplicitObstaclePadIds(
      obstacle,
      obstacleIndex,
    )
    const group = collectNonEmptyStrings([
      ...obstacle.connectedTo,
      ...explicitAndFragmentIds,
    ])
    if (group.length > 1) {
      connMap.addConnections([group])
    }
  }
}

const addDeclaredConnectionAliases = (
  connMap: ConnectivityMap,
  connections: ReadonlyArray<DeclaredConnection>,
): void => {
  for (const connection of connections) {
    const portIds = connection.pointsToConnect.flatMap((point) => [
      point.pcb_port_id,
      point.pointId,
    ])
    const group = collectNonEmptyStrings([
      connection.name,
      connection.rootConnectionName,
      connection.__netConnectionName,
      connection.source_trace_id,
      ...(connection.__rootConnectionNames ?? []),
      ...portIds,
    ])
    if (group.length > 1) {
      connMap.addConnections([group])
    }
  }
}

const buildPortMetadataByConnection = (
  nodes: ReadonlyArray<NodeWithPortPoints>,
): Map<string, string[]> => {
  const byConnection = new Map<string, Set<string>>()
  for (const node of nodes) {
    for (const port of node.portPoints) {
      const names = byConnection.get(port.connectionName) ?? new Set<string>()
      if (port.rootConnectionName) names.add(port.rootConnectionName)
      if (port.pcb_port_id) names.add(port.pcb_port_id)
      byConnection.set(port.connectionName, names)
    }
  }
  return new Map(
    [...byConnection.entries()].map(([name, ids]) => [name, [...ids]]),
  )
}

const registerRouteOwners = (
  connMap: ConnectivityMap,
  context: Pick<
    ForceImproveViaPadValidatorContext,
    "hdRoutes" | "nodeWithPortPoints"
  >,
): void => {
  const portMetadataByConnection = buildPortMetadataByConnection(
    context.nodeWithPortPoints,
  )
  for (const [routeIndex, route] of context.hdRoutes.entries()) {
    const points = route.route as ReadonlyArray<RoutePointWithMetadata>
    const pointIds = points.flatMap((point) => [
      point.pcb_port_id,
      point.rootConnectionName,
    ])
    const knownAliases = splitConstituentConnectionNames(
      route.connectionName,
    ).filter((name) => connMap.getNetConnectedToId(name) !== undefined)
    const traceId = `trace_${routeIndex}`
    const traceSegmentZeroId = `trace_${routeIndex}_0`
    const traceAliases = [traceId, traceSegmentZeroId].filter(
      (id) => connMap.getNetConnectedToId(id) !== undefined,
    )
    const group = collectNonEmptyStrings([
      getRouteOwnerId(routeIndex),
      route.connectionName,
      route.rootConnectionName,
      route.startPcbPortId,
      route.endPcbPortId,
      ...traceAliases,
      ...knownAliases,
      ...(portMetadataByConnection.get(route.connectionName) ?? []),
      ...pointIds,
    ])
    connMap.addConnections([group])
  }
}

const buildPadConnectivityMap = (
  context: ForceImproveViaPadValidatorContext,
  srjConnectivityMap: ConnectivityMap,
): ConnectivityMap => {
  const allRoutes = [...context.hdRoutes, ...context.fixedHdRoutes]
  const synthesizedSrj = buildSynthesizedSrjForRoutes(
    context.inputSrj,
    allRoutes,
  )
  const fullCircuitJson = convertToCircuitJson(synthesizedSrj, allRoutes, {
    minTraceWidth: context.inputSrj.minTraceWidth,
    minViaDiameter: context.inputSrj.minViaDiameter,
    originalSrj: context.inputSrj,
    includeOriginalConnections: true,
  }).filter((element) => element.type !== "pcb_via")
  const connMap = createDrcConnectivityMap(fullCircuitJson)
  for (const group of Object.values(srjConnectivityMap.netMap)) {
    if (group.length > 0) {
      connMap.addConnections([group])
    }
  }
  addRepresentedObstacleConnections(connMap, context)
  const connections = context.inputSrj.connections as DeclaredConnection[]
  addDeclaredConnectionAliases(connMap, connections)
  registerRouteOwners(connMap, context)
  return connMap
}

const buildCompiledPadsById = (
  staticCircuitJson: ReadonlyArray<AnyCircuitElement>,
): Map<string, IndexedObstacle> => {
  const byId = new Map<string, IndexedObstacle>()
  let order = 0
  for (const element of staticCircuitJson) {
    if (element.type !== "pcb_smtpad" && element.type !== "pcb_plated_hole") {
      continue
    }
    const compiled = compileTraceClearanceObstacle(element, order)
    byId.set(compiled.id, compiled)
    order += 1
  }
  return byId
}

const getDrillSpanLayers = (
  segment: { from_layer: string; to_layer: string },
  inputSrj: Pick<SimpleRouteJson, "layerCount" | "allowBlindAndBuriedVias">,
): LayerName[] => {
  const layerCount = inputSrj.layerCount
  const allowBlindAndBuried = inputSrj.allowBlindAndBuriedVias === true
  const span = allowBlindAndBuried
    ? segment
    : {
        from_layer: "top",
        to_layer: mapZToLayerName(layerCount - 1, layerCount),
      }
  return getViaLayers(span, layerCount) as LayerName[]
}

const collectOriginalTransitionPoints = (
  route: HighDensityRoute,
): Array<{ x: number; y: number }> => {
  const points: Array<{ x: number; y: number }> = [...route.vias]
  for (let index = 0; index < route.route.length - 1; index += 1) {
    const current = route.route[index]!
    const next = route.route[index + 1]!
    if (current.z === next.z) continue
    if (
      Math.abs(current.x - next.x) <= COLOCATED_POINT_EPSILON &&
      Math.abs(current.y - next.y) <= COLOCATED_POINT_EPSILON
    ) {
      points.push({ x: current.x, y: current.y })
    }
  }
  return points
}

const isStationaryQuantizedVia = (
  point: { x: number; y: number },
  originalPoints: ReadonlyArray<{ x: number; y: number }>,
): boolean =>
  originalPoints.some(
    (originalPoint) =>
      Math.abs(point.x - originalPoint.x) <= GRID_ROUNDING_TOLERANCE &&
      Math.abs(point.y - originalPoint.y) <= GRID_ROUNDING_TOLERANCE,
  )

const isInsideConnectedObstacle = (
  point: { x: number; y: number },
  obstacles: ReadonlyArray<Obstacle> | undefined,
): boolean => {
  if (!obstacles || obstacles.length === 0) return false
  return obstacles.some(
    (obstacle) =>
      pointToBoxDistance(point, obstacle) <= GRID_ROUNDING_TOLERANCE,
  )
}

const shouldSkipViaSegment = (
  segment: { x: number; y: number },
  filterContext: {
    stationaryPoints?: ReadonlyArray<{ x: number; y: number }>
    connectedObstacles?: ReadonlyArray<Obstacle>
  },
): boolean => {
  if (isInsideConnectedObstacle(segment, filterContext.connectedObstacles)) {
    return true
  }
  if (!filterContext.stationaryPoints) return false
  return isStationaryQuantizedVia(segment, filterContext.stationaryPoints)
}

const extractRoutePcbVias = (
  routeInfo: {
    globalIndex: number
    route: HighDensityRoute
    stationaryPoints?: ReadonlyArray<{ x: number; y: number }>
  },
  extractionContext: RouteViaExtractionContext,
): PcbVia[] => {
  if (routeInfo.route.vias.length === 0) return []
  const ownerId = getRouteOwnerId(routeInfo.globalIndex)
  const connectedObstacles =
    extractionContext.multilayerObstaclesByRouteIndex[routeInfo.globalIndex]
  const simplifiedSegments = convertHdRouteToSimplifiedRoute(
    routeInfo.route,
    extractionContext.inputSrj.layerCount,
    {
      defaultViaHoleDiameter: extractionContext.defaultViaHoleDiameter,
      connectedMultilayerObstacles: connectedObstacles,
      connMap: extractionContext.padConnectivityMap,
    },
  )
  const filterContext = {
    stationaryPoints: routeInfo.stationaryPoints,
    connectedObstacles,
  }
  const vias: PcbVia[] = []
  for (const segment of simplifiedSegments) {
    if (segment.route_type !== "via") continue
    if (shouldSkipViaSegment(segment, filterContext)) continue
    const defaultHole = extractionContext.defaultViaHoleDiameter
    vias.push({
      type: "pcb_via",
      pcb_via_id: ownerId,
      x: segment.x,
      y: segment.y,
      outer_diameter:
        segment.via_diameter ?? extractionContext.defaultViaDiameter,
      hole_diameter: segment.via_hole_diameter ?? defaultHole,
      layers: getDrillSpanLayers(segment, extractionContext.inputSrj),
    })
  }
  return vias
}

const collectMovedCandidateVias = (
  sample: Pick<
    ForceImproveViaPadSample,
    "routeIndexes" | "originalRoutes" | "candidateRoutes"
  >,
  extractionContext: RouteViaExtractionContext,
): PcbVia[] => {
  const vias: PcbVia[] = []
  for (const [localIndex, route] of sample.candidateRoutes.entries()) {
    const globalIndex = sample.routeIndexes[localIndex]!
    const originalRoute = sample.originalRoutes[localIndex]!
    const stationaryPoints = collectOriginalTransitionPoints(originalRoute)
    vias.push(
      ...extractRoutePcbVias(
        { globalIndex, route, stationaryPoints },
        extractionContext,
      ),
    )
  }
  return vias
}

const collectSampleViasForRoutes = (
  sampleRoutes: {
    routeIndexes: ReadonlyArray<number>
    routes: ReadonlyArray<HighDensityRoute>
  },
  extractionContext: RouteViaExtractionContext,
): PcbVia[] => {
  const vias: PcbVia[] = []
  for (const [localIndex, route] of sampleRoutes.routes.entries()) {
    const globalIndex = sampleRoutes.routeIndexes[localIndex]!
    const routeWithTransitions: HighDensityRoute = {
      ...route,
      vias: collectOriginalTransitionPoints(route),
    }
    vias.push(
      ...extractRoutePcbVias(
        { globalIndex, route: routeWithTransitions },
        extractionContext,
      ),
    )
  }
  return vias
}

const collectOriginalSampleVias = (
  sample: Pick<ForceImproveViaPadSample, "routeIndexes" | "originalRoutes">,
  extractionContext: RouteViaExtractionContext,
): PcbVia[] =>
  collectSampleViasForRoutes(
    { routeIndexes: sample.routeIndexes, routes: sample.originalRoutes },
    extractionContext,
  )

const collectMovedOriginalVias = (
  sample: Pick<
    ForceImproveViaPadSample,
    "routeIndexes" | "originalRoutes" | "candidateRoutes"
  >,
  extractionContext: RouteViaExtractionContext,
): PcbVia[] => {
  const vias: PcbVia[] = []
  for (const [localIndex, originalRoute] of sample.originalRoutes.entries()) {
    const globalIndex = sample.routeIndexes[localIndex]!
    const candidateRoute = sample.candidateRoutes[localIndex]!
    const stationaryPoints = collectOriginalTransitionPoints(candidateRoute)
    const routeWithTransitions: HighDensityRoute = {
      ...originalRoute,
      vias: collectOriginalTransitionPoints(originalRoute),
    }
    vias.push(
      ...extractRoutePcbVias(
        { globalIndex, route: routeWithTransitions, stationaryPoints },
        extractionContext,
      ),
    )
  }
  return vias
}

const collectSeverityByKey = (
  errors: ReadonlyArray<Record<string, unknown>>,
): Map<ViaPadViolationKey, number> => {
  const severityByKey = new Map<ViaPadViolationKey, number>()
  for (const error of errors) {
    const padIds = error.pcb_pad_ids as [string, string] | undefined
    if (!padIds) continue
    const key = `${padIds[0]}:${padIds[1]}`
    const severity =
      Number(error.minimum_clearance) - Number(error.actual_clearance)
    const previous = severityByKey.get(key) ?? 0
    if (severity > previous) {
      severityByKey.set(key, severity)
    }
  }
  return severityByKey
}

const measureSignedOwnerPadGap = (
  ownerVias: ReadonlyArray<PcbVia> | undefined,
  pad: IndexedObstacle | undefined,
): number | undefined => {
  if (!ownerVias || !pad) return undefined
  let minGap = Number.POSITIVE_INFINITY
  for (const via of ownerVias) {
    if (!via.layers.some((layer) => pad.layers.includes(layer))) continue
    const gap = getTraceObstacleClearance(via, via, via.outer_diameter, pad).gap
    if (gap < minGap) minGap = gap
  }
  if (!Number.isFinite(minGap)) return undefined
  return minGap
}

const groupViasByOwner = (
  vias: ReadonlyArray<PcbVia>,
): Map<string, PcbVia[]> => {
  const byOwner = new Map<string, PcbVia[]>()
  for (const via of vias) {
    const list = byOwner.get(via.pcb_via_id)
    if (list) {
      list.push(via)
      continue
    }
    byOwner.set(via.pcb_via_id, [via])
  }
  return byOwner
}

const evaluateMovedOverlapProfiles = (
  vias: PcbVia[],
  prepared: PreparedViaPadEvaluation,
): Map<string, OverlapSeverityProfile> => {
  if (vias.length === 0) return new Map()
  const errors = prepared.evaluateBaselineViaPads(
    vias,
    prepared.padConnectivityMap,
  )
  const viasByOwner = groupViasByOwner(vias)
  const byOwner = new Map<string, OverlapSeverityProfile>()
  for (const error of errors) {
    const padIds = error.pcb_pad_ids as [string, string] | undefined
    if (!padIds) continue
    const [ownerId, padId] = padIds
    const signedGap =
      measureSignedOwnerPadGap(
        viasByOwner.get(ownerId),
        prepared.compiledPadsById.get(padId),
      ) ?? Number(error.actual_clearance)
    const overlap = Math.max(0, -signedGap)
    const severity = Number(error.minimum_clearance) - signedGap
    const prev = byOwner.get(ownerId) ?? EMPTY_OVERLAP_PROFILE
    byOwner.set(ownerId, {
      maxOverlap: Math.max(prev.maxOverlap, overlap),
      maxSeverity: Math.max(prev.maxSeverity, severity),
    })
  }
  return byOwner
}

const reducesForeignPadOverlap = (
  baseline: OverlapSeverityProfile | undefined,
  candidate: OverlapSeverityProfile | undefined,
): boolean => {
  // Polygon distance clamps overlap to zero; signed copper gap detects when a
  // moved via genuinely escapes a foreign-pad overlap into a milder margin gap.
  if (!baseline || baseline.maxOverlap <= GRID_ROUNDING_TOLERANCE) {
    return false
  }
  const next = candidate ?? EMPTY_OVERLAP_PROFILE
  if (next.maxOverlap + GRID_ROUNDING_TOLERANCE >= baseline.maxOverlap) {
    return false
  }
  return next.maxSeverity < baseline.maxSeverity - GRID_ROUNDING_TOLERANCE
}

const collectWorsenedLocalRouteIndexes = (
  sample: Pick<
    ForceImproveViaPadSample,
    "routeIndexes" | "originalRoutes" | "candidateRoutes"
  >,
  prepared: PreparedViaPadEvaluation,
): Set<number> => {
  const movedVias = collectMovedCandidateVias(
    sample,
    prepared.extractionContext,
  )
  if (movedVias.length === 0) return new Set()
  const candidateErrors = prepared.evaluateCandidateViaPads(
    movedVias,
    prepared.padConnectivityMap,
  )
  if (candidateErrors.length === 0) return new Set()
  const originalVias = collectOriginalSampleVias(
    sample,
    prepared.extractionContext,
  )
  const originalSeverityByKey = collectSeverityByKey(
    prepared.evaluateBaselineViaPads(originalVias, prepared.padConnectivityMap),
  )
  const localByOwner = new Map<string, number>(
    sample.routeIndexes.map((globalIndex, localIndex) => [
      getRouteOwnerId(globalIndex),
      localIndex,
    ]),
  )
  const worsenedLocals = new Set<number>()
  for (const [key, severity] of collectSeverityByKey(candidateErrors)) {
    const baseline = originalSeverityByKey.get(key) ?? 0
    if (severity <= baseline + GRID_ROUNDING_TOLERANCE) continue
    const ownerId = key.slice(0, key.indexOf(":"))
    const localIndex = localByOwner.get(ownerId)
    if (localIndex !== undefined) worsenedLocals.add(localIndex)
  }
  return worsenedLocals
}

const createPeerShortfallContext = (
  fixedRoutes: ReadonlyArray<HighDensityRoute>,
  prepared: PreparedViaPadEvaluation,
): PeerCopperShortfallContext => ({
  fixedRoutes,
  padConnectivityMap: prepared.padConnectivityMap,
  clearance: prepared.peerClearance,
  board: {
    layerCount: prepared.inputSrj.layerCount,
    allowBlindAndBuriedVias: prepared.inputSrj.allowBlindAndBuriedVias,
  },
})

const isSafeOverlapEscapeCandidate = (
  sample: ForceImproveViaPadSample,
  shortfallContext: PeerCopperShortfallContext,
): boolean => {
  // Co-optimized sibling routes may settle slightly below nominal clearance, so
  // block only fixed-copper encroachments or physical sibling copper contacts.
  if (sample.worsensFixedViaClearance([...sample.candidateRoutes])) {
    return false
  }
  const candidateFixed = measureFixedPeerShortfall(
    sample.candidateRoutes,
    shortfallContext,
  )
  const originalFixed = measureFixedPeerShortfall(
    sample.originalRoutes,
    shortfallContext,
  )
  if (candidateFixed > originalFixed + GRID_ROUNDING_TOLERANCE) {
    return false
  }
  const contactContext = { ...shortfallContext, clearance: 0 }
  const candidateContact = measureSiblingPeerShortfall(
    sample.candidateRoutes,
    contactContext,
  )
  const originalContact = measureSiblingPeerShortfall(
    sample.originalRoutes,
    contactContext,
  )
  return candidateContact <= originalContact + GRID_ROUNDING_TOLERANCE
}

const summarizeNodeForeignPadOverlap = (
  vias: PcbVia[],
  prepared: PreparedViaPadEvaluation,
): NodeOverlapSummary => {
  if (vias.length === 0) return { maxOverlap: 0, totalOverlap: 0 }
  const errors = prepared.evaluateBaselineViaPads(
    vias,
    prepared.padConnectivityMap,
  )
  const viasByOwner = groupViasByOwner(vias)
  const overlapByKey = new Map<ViaPadViolationKey, number>()
  for (const error of errors) {
    const padIds = error.pcb_pad_ids as [string, string] | undefined
    if (!padIds) continue
    const [ownerId, padId] = padIds
    const signedGap =
      measureSignedOwnerPadGap(
        viasByOwner.get(ownerId),
        prepared.compiledPadsById.get(padId),
      ) ?? Number(error.actual_clearance)
    const overlap = Math.max(0, -signedGap)
    const key = `${ownerId}:${padId}`
    if (overlap > (overlapByKey.get(key) ?? 0)) {
      overlapByKey.set(key, overlap)
    }
  }
  let maxOverlap = 0
  let totalOverlap = 0
  for (const overlap of overlapByKey.values()) {
    totalOverlap += overlap
    if (overlap > maxOverlap) maxOverlap = overlap
  }
  return { maxOverlap, totalOverlap }
}

const reducesNodeForeignPadOverlap = (
  sample: ForceImproveViaPadSample,
  nodeContext: {
    prepared: PreparedViaPadEvaluation
    shortfallContext: PeerCopperShortfallContext
  },
): boolean => {
  const { prepared, shortfallContext } = nodeContext
  const originalVias = collectOriginalSampleVias(
    sample,
    prepared.extractionContext,
  )
  const originalSummary = summarizeNodeForeignPadOverlap(originalVias, prepared)
  if (originalSummary.maxOverlap <= GRID_ROUNDING_TOLERANCE) return false
  if (!isSafeOverlapEscapeCandidate(sample, shortfallContext)) return false
  const candidateVias = collectSampleViasForRoutes(
    { routeIndexes: sample.routeIndexes, routes: sample.candidateRoutes },
    prepared.extractionContext,
  )
  const candidateSummary = summarizeNodeForeignPadOverlap(
    candidateVias,
    prepared,
  )
  if (
    candidateSummary.maxOverlap + GRID_ROUNDING_TOLERANCE >=
    originalSummary.maxOverlap
  ) {
    return false
  }
  return (
    candidateSummary.totalOverlap + GRID_ROUNDING_TOLERANCE <
    originalSummary.totalOverlap
  )
}

const canExcuseOverlapEscapeGroup = (
  sample: ForceImproveViaPadSample,
  groupCheck: OverlapEscapeGroupCheck,
): boolean => {
  if (!groupCheck.safeEscapeCandidate) return false
  for (const localIndex of groupCheck.netLocals) {
    if (!groupCheck.rawSeedLocals.has(localIndex)) continue
    const ownerId = getRouteOwnerId(sample.routeIndexes[localIndex]!)
    const escaped = reducesForeignPadOverlap(
      groupCheck.originalMoved.get(ownerId),
      groupCheck.candidateMoved.get(ownerId),
    )
    if (!escaped) return false
  }
  return true
}

const filterOverlapEscapingSeeds = (
  sample: ForceImproveViaPadSample,
  seedContext: {
    rawSeedLocals: Set<number>
    prepared: PreparedViaPadEvaluation
  },
): Set<number> => {
  const { rawSeedLocals, prepared } = seedContext
  const originalMoved = evaluateMovedOverlapProfiles(
    collectMovedOriginalVias(sample, prepared.extractionContext),
    prepared,
  )
  const hasOriginalOverlap = [...rawSeedLocals].some((localIndex) => {
    const ownerId = getRouteOwnerId(sample.routeIndexes[localIndex]!)
    const overlap = originalMoved.get(ownerId)?.maxOverlap ?? 0
    return overlap > GRID_ROUNDING_TOLERANCE
  })
  if (!hasOriginalOverlap) return rawSeedLocals
  const movedCandidateVias = collectMovedCandidateVias(
    sample,
    prepared.extractionContext,
  )
  const candidateMoved = evaluateMovedOverlapProfiles(
    movedCandidateVias,
    prepared,
  )
  const shortfallContext = createPeerShortfallContext(
    sample.fixedRoutes,
    prepared,
  )
  const safeEscapeCandidate = isSafeOverlapEscapeCandidate(
    sample,
    shortfallContext,
  )
  const remainingSeeds = new Set<number>()
  for (const localIndex of rawSeedLocals) {
    const netLocals = expandSameNetLocalIndexes(sample.originalRoutes, {
      seedLocalIndexes: new Set([localIndex]),
      padConnectivityMap: prepared.padConnectivityMap,
    })
    const excused = canExcuseOverlapEscapeGroup(sample, {
      netLocals,
      rawSeedLocals,
      originalMoved,
      candidateMoved,
      safeEscapeCandidate,
    })
    if (!excused) remainingSeeds.add(localIndex)
  }
  return remainingSeeds
}

const tryPartialNetRevert = (
  sample: ForceImproveViaPadSample,
  revertContext: {
    revertingLocals: ReadonlySet<number>
    candidateShortfall: number
    shortfallContext: PeerCopperShortfallContext
  },
): HighDensityRoute[] | undefined => {
  const { revertingLocals, candidateShortfall, shortfallContext } =
    revertContext
  if (revertingLocals.size >= sample.routeIndexes.length) return undefined
  const mixedRoutes = sample.candidateRoutes.map((route, localIndex) => {
    if (revertingLocals.has(localIndex)) {
      return sample.originalRoutes[localIndex]!
    }
    return route
  })
  if (sample.worsensFixedViaClearance(mixedRoutes)) return undefined
  const mixedShortfall = measureForceImprovePeerShortfall(
    mixedRoutes,
    shortfallContext,
  )
  if (mixedShortfall <= candidateShortfall + GRID_ROUNDING_TOLERANCE) {
    return mixedRoutes
  }
  return undefined
}

const resolveSampleAfterPadViolation = (
  sample: ForceImproveViaPadSample,
  violationContext: {
    seedLocalIndexes: ReadonlySet<number>
    prepared: PreparedViaPadEvaluation
  },
): ReadonlyArray<HighDensityRoute> | undefined => {
  const { seedLocalIndexes, prepared } = violationContext
  const revertingLocals = expandSameNetLocalIndexes(sample.originalRoutes, {
    seedLocalIndexes,
    padConnectivityMap: prepared.padConnectivityMap,
  })
  const shortfallContext = createPeerShortfallContext(
    sample.fixedRoutes,
    prepared,
  )
  const candidateShortfall = measureForceImprovePeerShortfall(
    sample.candidateRoutes,
    shortfallContext,
  )
  const partialRoutes = tryPartialNetRevert(sample, {
    revertingLocals,
    candidateShortfall,
    shortfallContext,
  })
  if (partialRoutes) return partialRoutes
  const originalShortfall = measureForceImprovePeerShortfall(
    sample.originalRoutes,
    shortfallContext,
  )
  if (candidateShortfall + GRID_ROUNDING_TOLERANCE < originalShortfall) {
    return sample.candidateRoutes
  }
  if (reducesNodeForeignPadOverlap(sample, { prepared, shortfallContext })) {
    return sample.candidateRoutes
  }
  return undefined
}

const createRouteViaExtractionContext = (
  context: ForceImproveViaPadValidatorContext,
  padConnectivityMap: ConnectivityMap,
): RouteViaExtractionContext => {
  const viaDimensions = getViaDimensions(context.inputSrj)
  const multilayerObstacles = context.inputSrj.obstacles.filter(
    (obstacle) =>
      isExistingMultilayerObstacle(obstacle) ||
      Boolean(obstacle.circuitJsonMetadata?.pcb_via_id),
  )
  return {
    inputSrj: context.inputSrj,
    defaultViaDiameter: viaDimensions.padDiameter,
    defaultViaHoleDiameter: viaDimensions.holeDiameter,
    padConnectivityMap,
    multilayerObstaclesByRouteIndex: context.hdRoutes.map((route) =>
      multilayerObstacles.filter((obstacle) =>
        isObstacleConnectedToRoute(obstacle, route, padConnectivityMap),
      ),
    ),
  }
}

const resolvePeerClearance = (inputSrj: SimpleRouteJson): number =>
  Math.max(
    RELAXED_DRC_OPTIONS.traceClearance,
    RELAXED_DRC_OPTIONS.viaClearance,
    inputSrj.minTraceToPadEdgeClearance ?? 0,
    inputSrj.defaultObstacleMargin ?? 0,
  )

/**
 * Resolves force-improved node candidates against board pad clearances,
 * reverting violating nets unless doing so re-introduces pad or peer shorts.
 */
export const createForceImproveViaPadValidator = (
  context: ForceImproveViaPadValidatorContext,
): ForceImproveViaPadResolver => {
  const compiledPadsById = buildCompiledPadsById(context.staticCircuitJson)
  if (compiledPadsById.size === 0) {
    return (sample) => sample.candidateRoutes
  }
  // Pipeline9HighDensitySolver enforces minViaEdgeToPadEdgeClearance (default
  // 0.1 mm) during HD routing and defers wider pad margins to joint DRC repair.
  const minClearance =
    context.inputSrj.minViaEdgeToPadEdgeClearance ??
    RELAXED_DRC_OPTIONS.traceClearance
  const allowViaInPad = context.inputSrj.allowViaInPad
  const evaluateCandidateViaPads = createViaPadClearanceEvaluator(
    context.staticCircuitJson,
    { allowViaInPad, minClearance },
  )
  const evaluateBaselineViaPads = createViaPadClearanceEvaluator(
    context.staticCircuitJson,
    { allowViaInPad, minClearance, clearanceTolerance: 0 },
  )
  const srjConnectivityMap = getConnectivityMapFromSimpleRouteJson(
    context.inputSrj,
  )
  const padConnectivityMap = buildPadConnectivityMap(
    context,
    srjConnectivityMap,
  )
  const prepared: PreparedViaPadEvaluation = {
    inputSrj: context.inputSrj,
    peerClearance: resolvePeerClearance(context.inputSrj),
    compiledPadsById,
    evaluateCandidateViaPads,
    evaluateBaselineViaPads,
    padConnectivityMap,
    extractionContext: createRouteViaExtractionContext(
      context,
      padConnectivityMap,
    ),
  }
  return (sample) => {
    const rawSeedLocals = collectWorsenedLocalRouteIndexes(sample, prepared)
    if (rawSeedLocals.size === 0) {
      return sample.candidateRoutes
    }
    const seedLocalIndexes = filterOverlapEscapingSeeds(sample, {
      rawSeedLocals,
      prepared,
    })
    if (seedLocalIndexes.size === 0) {
      return sample.candidateRoutes
    }
    return resolveSampleAfterPadViolation(sample, {
      seedLocalIndexes,
      prepared,
    })
  }
}
