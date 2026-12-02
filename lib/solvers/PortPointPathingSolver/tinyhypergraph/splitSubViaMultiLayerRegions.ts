import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { PreloadedTracePortAssignment } from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"
import { hasPreloadedTraceSectionMetadata } from "./serializePreloadedTraceAssignments"

/**
 * Inputs required to partition multi-layer regions whose smaller physical
 * dimension cannot accommodate a through-hole via pad.
 */
export type SplitSubViaMultiLayerRegionsInput = {
  serializedHyperGraph: SerializedHyperGraph
  minViaPadDiameter?: number
  targetRegionIds?: ReadonlySet<string>
}

type SerializedRegion = SerializedHyperGraph["regions"][number]
type SerializedPort = SerializedHyperGraph["ports"][number]
type SerializedConnection = NonNullable<
  SerializedHyperGraph["connections"]
>[number]
type SerializedSolvedRoute = NonNullable<
  SerializedHyperGraph["solvedRoutes"]
>[number]
type SerializedAssignment = NonNullable<SerializedRegion["assignments"]>[number]

type PortPreloadAssignmentMetadata = {
  z?: number
  _preloadedTracePortAssignments?: PreloadedTracePortAssignment[]
}

type RegionLayerMetadata = {
  capacityMeshNodeId?: string
  width?: number
  height?: number
  availableZ?: number[]
  netId?: number
  NetId?: number
  _tinyTerminal?: boolean
  _assignableVia?: boolean
  _isComponentTopologyNode?: boolean
  _hasMultiLayerEndpoint?: boolean
  _isVirtualOffboard?: boolean
  _containsTarget?: boolean
  _containsObstacle?: boolean
  _offBoardConnectionId?: string
  _connectedTo?: string[]
}

type SplitRegionPlan = {
  originalRegion: SerializedRegion
  layers: number[]
  splitIdByLayer: Map<number, string>
  fallbackSplitId: string
}

type EndpointRewriteContext = {
  regionId: string
  portId: string | undefined
  portById: ReadonlyMap<string, SerializedPort>
  planByRegionId: ReadonlyMap<string, SplitRegionPlan>
}

type BuildSplitRegionsContext = {
  plan: SplitRegionPlan
  pointIdsBySplitId: ReadonlyMap<string, string[]>
  assignmentsBySplitId: ReadonlyMap<string, SerializedAssignment[]>
  endpointSplitIds: ReadonlySet<string>
}

// Allow tiny floating-point jitter on meshes subdivided right at the via diameter.
export const SUB_VIA_DIMENSION_TOLERANCE_MM = 1e-6

// Intra-node solvers accommodate >= 0.38x viaDiameter cells through negative
// BOUNDARY_PADDING overhang into open neighbors, whereas <= 0.36x cells cannot
// contain even a 0.5x drill core without encroaching adjacent breakout lanes.
export const SUB_VIA_DRILL_CORE_RATIO = 0.36

export const isPositiveViaPadDiameter = (
  minViaPadDiameter: number | undefined,
): minViaPadDiameter is number => {
  if (minViaPadDiameter === undefined) return false
  return Number.isFinite(minViaPadDiameter) && minViaPadDiameter > 0
}

const asRegionLayerMetadata = (metadata: unknown): RegionLayerMetadata => {
  if (typeof metadata === "object" && metadata !== null) {
    return metadata as RegionLayerMetadata
  }
  return {}
}

const asPortPreloadMetadata = (
  metadata: unknown,
): PortPreloadAssignmentMetadata => {
  if (typeof metadata === "object" && metadata !== null) {
    return metadata as PortPreloadAssignmentMetadata
  }
  return {}
}

const getPortLayerZ = (port: SerializedPort | undefined): number => {
  const rawZ = Number(port?.d?.z ?? 0)
  if (Number.isInteger(rawZ) && rawZ >= 0) {
    return rawZ
  }
  return 0
}

const getUniqueSortedLayers = (layers: readonly number[]): number[] => {
  const validLayers = [
    ...new Set(layers.filter((layer) => Number.isInteger(layer) && layer >= 0)),
  ]
  for (let i = 1; i < validLayers.length; i++) {
    const current = validLayers[i]!
    let j = i - 1
    while (j >= 0 && validLayers[j]! > current) {
      validLayers[j + 1] = validLayers[j]!
      j -= 1
    }
    validLayers[j + 1] = current
  }
  return validLayers
}

const sortTraceCrossings = (
  crossings: readonly {
    port: SerializedPort
    assignment: PreloadedTracePortAssignment
  }[],
): { port: SerializedPort; assignment: PreloadedTracePortAssignment }[] => {
  const ordered = [...crossings]
  for (let i = 1; i < ordered.length; i++) {
    const current = ordered[i]!
    let j = i - 1
    while (
      j >= 0 &&
      (ordered[j]!.assignment.routePosition >
        current.assignment.routePosition ||
        (ordered[j]!.assignment.routePosition ===
          current.assignment.routePosition &&
          ordered[j]!.assignment.z > current.assignment.z))
    ) {
      ordered[j + 1] = ordered[j]!
      j -= 1
    }
    ordered[j + 1] = current
  }
  return ordered
}

const recordTraceCrossLayerRegions = (
  crossings: readonly {
    port: SerializedPort
    assignment: PreloadedTracePortAssignment
  }[],
  crossLayerRegionIds: Set<string>,
): void => {
  const ordered = sortTraceCrossings(crossings)
  for (let i = 0; i < ordered.length - 1; i++) {
    const from = ordered[i]!
    const to = ordered[i + 1]!
    if (from.port.portId === to.port.portId) continue
    if (from.assignment.z === to.assignment.z) continue
    const toRegions = new Set([to.port.region1Id, to.port.region2Id])
    for (const regionId of [from.port.region1Id, from.port.region2Id]) {
      if (toRegions.has(regionId)) {
        crossLayerRegionIds.add(regionId)
      }
    }
  }
}

/**
 * Identifies regions where preloaded boundary trace crossings transition across
 * copper layers, including collapsed corner crossings without explicit segments.
 */
export const collectPreloadedCrossLayerRegionIds = (
  ports: readonly SerializedPort[],
): Set<string> => {
  const crossingsByTraceId = new Map<
    string,
    Array<{ port: SerializedPort; assignment: PreloadedTracePortAssignment }>
  >()
  for (const port of ports) {
    const assignments =
      asPortPreloadMetadata(port.d)._preloadedTracePortAssignments ?? []
    for (const assignment of assignments) {
      const existing = crossingsByTraceId.get(assignment.traceId) ?? []
      existing.push({ port, assignment })
      crossingsByTraceId.set(assignment.traceId, existing)
    }
  }

  const crossLayerRegionIds = new Set<string>()
  for (const crossings of crossingsByTraceId.values()) {
    recordTraceCrossLayerRegions(crossings, crossLayerRegionIds)
  }
  return crossLayerRegionIds
}

const preservesMultiLayerConductivity = (
  data: RegionLayerMetadata,
): boolean => {
  if (data._tinyTerminal || data._assignableVia) return true
  if (data._hasMultiLayerEndpoint || data._isVirtualOffboard) return true
  return typeof data._offBoardConnectionId === "string"
}

const isSmallerThanViaPad = (
  data: RegionLayerMetadata,
  minViaPadDiameter: number,
): boolean => {
  if (!Number.isFinite(data.width) || !Number.isFinite(data.height)) {
    return false
  }
  const minDimension = Math.min(data.width!, data.height!)
  return minDimension < minViaPadDiameter - SUB_VIA_DIMENSION_TOLERANCE_MM
}

/**
 * Checks whether a region's smaller physical axis is narrower than a via drill
 * core (`<= 0.36 * minViaPadDiameter`), making any in-cell via impossible.
 */
export const isSubViaDrillCoreRegion = (
  region: SerializedRegion,
  minViaPadDiameter: number,
): boolean => {
  const data = asRegionLayerMetadata(region.d)
  if (!Number.isFinite(data.width) || !Number.isFinite(data.height)) {
    return false
  }
  const minDimension = Math.min(data.width!, data.height!)
  return (
    minDimension <=
    minViaPadDiameter * SUB_VIA_DRILL_CORE_RATIO +
      SUB_VIA_DIMENSION_TOLERANCE_MM
  )
}

const hasCrossLayerPreloadedAssignment = (
  region: SerializedRegion,
  portById: ReadonlyMap<string, SerializedPort>,
): boolean => {
  for (const assignment of region.assignments ?? []) {
    const firstPort = portById.get(assignment.regionPort1Id)
    const secondPort = portById.get(assignment.regionPort2Id)
    if (!firstPort || !secondPort) continue
    if (getPortLayerZ(firstPort) !== getPortLayerZ(secondPort)) {
      return true
    }
  }
  return false
}

/**
 * Determines whether a multi-layer routing cell must be split into independent
 * single-layer cells because a via pad cannot fit inside its narrower axis.
 */
export const shouldSplitSubViaRegion = (
  region: SerializedRegion,
  context: {
    minViaPadDiameter: number
    portById: ReadonlyMap<string, SerializedPort>
    preloadedCrossLayerRegionIds?: ReadonlySet<string>
  },
): boolean => {
  if (context.preloadedCrossLayerRegionIds?.has(region.regionId)) {
    return false
  }
  const data = asRegionLayerMetadata(region.d)
  if (preservesMultiLayerConductivity(data)) return false
  if (!Array.isArray(data.availableZ)) return false
  if (getUniqueSortedLayers(data.availableZ).length < 2) return false
  if (!isSmallerThanViaPad(data, context.minViaPadDiameter)) return false
  return !hasCrossLayerPreloadedAssignment(region, context.portById)
}

const collectSplitLayersForRegion = (
  region: SerializedRegion,
  incidentPorts: readonly SerializedPort[],
): number[] => {
  const data = asRegionLayerMetadata(region.d)
  const combinedLayers = [
    ...(data.availableZ ?? []),
    ...incidentPorts.map((port) => getPortLayerZ(port)),
  ]
  return getUniqueSortedLayers(combinedLayers)
}

const createSplitRegionId = (
  baseRegionId: string,
  context: { layer: number; usedRegionIds: Set<string> },
): string => {
  let candidateId = `${baseRegionId}::z${context.layer}`
  while (context.usedRegionIds.has(candidateId)) {
    candidateId = `${candidateId}:next`
  }
  context.usedRegionIds.add(candidateId)
  return candidateId
}

const collectIncidentPortsByRegionId = (
  ports: readonly SerializedPort[],
): Map<string, SerializedPort[]> => {
  const portsByRegionId = new Map<string, SerializedPort[]>()
  for (const port of ports) {
    for (const regionId of [port.region1Id, port.region2Id]) {
      const existing = portsByRegionId.get(regionId) ?? []
      existing.push(port)
      portsByRegionId.set(regionId, existing)
    }
  }
  return portsByRegionId
}

const createPlanForRegion = (
  region: SerializedRegion,
  context: {
    incidentPorts: readonly SerializedPort[]
    usedRegionIds: Set<string>
  },
): SplitRegionPlan | undefined => {
  const layers = collectSplitLayersForRegion(region, context.incidentPorts)
  if (layers.length < 2) return undefined
  const splitIdByLayer = new Map<number, string>()
  for (const layer of layers) {
    splitIdByLayer.set(
      layer,
      createSplitRegionId(region.regionId, {
        layer,
        usedRegionIds: context.usedRegionIds,
      }),
    )
  }
  return {
    originalRegion: region,
    layers,
    splitIdByLayer,
    fallbackSplitId: splitIdByLayer.get(layers[0]!)!,
  }
}

const buildSplitPlans = (
  serializedHyperGraph: SerializedHyperGraph,
  context: {
    minViaPadDiameter: number
    portById: ReadonlyMap<string, SerializedPort>
    preloadedCrossLayerRegionIds: ReadonlySet<string>
    targetRegionIds?: ReadonlySet<string>
  },
): Map<string, SplitRegionPlan> => {
  const usedRegionIds = new Set(
    serializedHyperGraph.regions.map((region) => region.regionId),
  )
  const incidentPortsByRegionId = collectIncidentPortsByRegionId(
    serializedHyperGraph.ports,
  )
  const planByRegionId = new Map<string, SplitRegionPlan>()

  for (const region of serializedHyperGraph.regions) {
    if (
      context.targetRegionIds &&
      !context.targetRegionIds.has(region.regionId)
    ) {
      continue
    }
    if (!shouldSplitSubViaRegion(region, context)) continue
    const plan = createPlanForRegion(region, {
      incidentPorts: incidentPortsByRegionId.get(region.regionId) ?? [],
      usedRegionIds,
    })
    if (plan) {
      planByRegionId.set(region.regionId, plan)
    }
  }

  return planByRegionId
}

const addPortPointToSplitSet = (
  pointIdSetBySplitId: Map<string, Set<string>>,
  entry: { splitId: string; portId: string },
): void => {
  let pointIds = pointIdSetBySplitId.get(entry.splitId)
  if (!pointIds) {
    pointIds = new Set<string>()
    pointIdSetBySplitId.set(entry.splitId, pointIds)
  }
  pointIds.add(entry.portId)
}

const seedOriginalRegionPointIds = (
  pointIdSetBySplitId: Map<string, Set<string>>,
  context: {
    planByRegionId: ReadonlyMap<string, SplitRegionPlan>
    portById: ReadonlyMap<string, SerializedPort>
  },
): void => {
  for (const plan of context.planByRegionId.values()) {
    for (const portId of plan.originalRegion.pointIds) {
      const port = context.portById.get(portId)
      if (!port) continue
      const splitId =
        plan.splitIdByLayer.get(getPortLayerZ(port)) ?? plan.fallbackSplitId
      addPortPointToSplitSet(pointIdSetBySplitId, { splitId, portId })
    }
  }
}

const rewriteSinglePortEndpoints = (
  port: SerializedPort,
  context: {
    planByRegionId: ReadonlyMap<string, SplitRegionPlan>
    pointIdSetBySplitId: Map<string, Set<string>>
  },
): void => {
  const portZ = getPortLayerZ(port)
  const plan1 = context.planByRegionId.get(port.region1Id)
  if (plan1) {
    const splitId1 = plan1.splitIdByLayer.get(portZ) ?? plan1.fallbackSplitId
    port.region1Id = splitId1
    addPortPointToSplitSet(context.pointIdSetBySplitId, {
      splitId: splitId1,
      portId: port.portId,
    })
  }
  const plan2 = context.planByRegionId.get(port.region2Id)
  if (plan2) {
    const splitId2 = plan2.splitIdByLayer.get(portZ) ?? plan2.fallbackSplitId
    port.region2Id = splitId2
    addPortPointToSplitSet(context.pointIdSetBySplitId, {
      splitId: splitId2,
      portId: port.portId,
    })
  }
}

const rewritePortsAndCollectPointIds = (
  serializedHyperGraph: SerializedHyperGraph,
  context: {
    planByRegionId: ReadonlyMap<string, SplitRegionPlan>
    portById: ReadonlyMap<string, SerializedPort>
  },
): Map<string, string[]> => {
  const pointIdSetBySplitId = new Map<string, Set<string>>()
  seedOriginalRegionPointIds(pointIdSetBySplitId, context)
  for (const port of serializedHyperGraph.ports) {
    rewriteSinglePortEndpoints(port, {
      planByRegionId: context.planByRegionId,
      pointIdSetBySplitId,
    })
  }
  return new Map(
    [...pointIdSetBySplitId.entries()].map(([splitId, pointIds]) => [
      splitId,
      [...pointIds],
    ]),
  )
}

const resolveEndpointSplitRegionId = (
  context: EndpointRewriteContext,
): string => {
  const plan = context.planByRegionId.get(context.regionId)
  if (!plan) return context.regionId
  const endpointPort = context.portId
    ? context.portById.get(context.portId)
    : undefined
  if (!endpointPort) return plan.fallbackSplitId
  return (
    plan.splitIdByLayer.get(getPortLayerZ(endpointPort)) ?? plan.fallbackSplitId
  )
}

const rewriteConnectionsAndCollectEndpoints = (
  connections: SerializedConnection[],
  context: {
    solvedRoutes: readonly SerializedSolvedRoute[]
    portById: ReadonlyMap<string, SerializedPort>
    planByRegionId: ReadonlyMap<string, SplitRegionPlan>
  },
): Set<string> => {
  const solvedRouteById = new Map(
    context.solvedRoutes.map((route) => [route.connection.connectionId, route]),
  )
  const endpointSplitIds = new Set<string>()

  for (const connection of connections) {
    const solvedRoute = solvedRouteById.get(connection.connectionId)
    const startPortId = solvedRoute?.path[0]?.portId
    const endPortId = solvedRoute?.path[solvedRoute.path.length - 1]?.portId
    connection.startRegionId = resolveEndpointSplitRegionId({
      regionId: connection.startRegionId,
      portId: startPortId,
      portById: context.portById,
      planByRegionId: context.planByRegionId,
    })
    connection.endRegionId = resolveEndpointSplitRegionId({
      regionId: connection.endRegionId,
      portId: endPortId,
      portById: context.portById,
      planByRegionId: context.planByRegionId,
    })
    if (!hasPreloadedTraceSectionMetadata(connection)) {
      endpointSplitIds.add(connection.startRegionId)
      endpointSplitIds.add(connection.endRegionId)
    }
  }

  return endpointSplitIds
}

const partitionRegionAssignmentsBySplitId = (
  planByRegionId: ReadonlyMap<string, SplitRegionPlan>,
  portById: ReadonlyMap<string, SerializedPort>,
): Map<string, SerializedAssignment[]> => {
  const assignmentsBySplitId = new Map<string, SerializedAssignment[]>()
  for (const plan of planByRegionId.values()) {
    for (const assignment of plan.originalRegion.assignments ?? []) {
      const port = portById.get(assignment.regionPort1Id)
      const splitId =
        plan.splitIdByLayer.get(getPortLayerZ(port)) ?? plan.fallbackSplitId
      const existing = assignmentsBySplitId.get(splitId) ?? []
      existing.push(assignment)
      assignmentsBySplitId.set(splitId, existing)
    }
  }
  return assignmentsBySplitId
}

const getExplicitRegionNetId = (
  data: RegionLayerMetadata,
): number | undefined => {
  if (typeof data.netId === "number") return data.netId
  if (typeof data.NetId === "number") return data.NetId
  return undefined
}

const resolveSplitLayerNetId = (
  data: RegionLayerMetadata,
  isEndpointLayer: boolean,
): number => {
  const explicitNetId = getExplicitRegionNetId(data)
  // Unowned multi-layer regions stay unreserved (-1) on every split layer so
  // single-layer loader inference does not lock a transit slice to one endpoint.
  if (explicitNetId === undefined || explicitNetId < 0) {
    return -1
  }
  if (data._connectedTo?.length || isEndpointLayer) {
    return explicitNetId
  }
  return -1
}

const createSplitRegionsForPlan = (
  context: BuildSplitRegionsContext,
): SerializedRegion[] => {
  const originalData = asRegionLayerMetadata(context.plan.originalRegion.d)
  return context.plan.layers.map((layer): SerializedRegion => {
    const splitId = context.plan.splitIdByLayer.get(layer)!
    const assignments = context.assignmentsBySplitId.get(splitId)
    const netId = resolveSplitLayerNetId(
      originalData,
      context.endpointSplitIds.has(splitId),
    )
    return {
      regionId: splitId,
      pointIds: context.pointIdsBySplitId.get(splitId) ?? [],
      ...(assignments?.length ? { assignments } : {}),
      d: {
        ...context.plan.originalRegion.d,
        availableZ: [layer],
        netId,
      },
    }
  })
}

/**
 * Splits multi-layer routing cells narrower than `minViaPadDiameter` into
 * independent single-layer hypergraph regions so global routing can traverse
 * each copper layer without planning physically impossible via transitions or
 * same-layer crossings inside sub-via corridors.
 */
export const splitSubViaMultiLayerRegions = (
  input: SplitSubViaMultiLayerRegionsInput,
): void => {
  const { serializedHyperGraph, minViaPadDiameter } = input
  if (!isPositiveViaPadDiameter(minViaPadDiameter)) return

  const portById = new Map(
    serializedHyperGraph.ports.map((port) => [port.portId, port]),
  )
  const preloadedCrossLayerRegionIds = collectPreloadedCrossLayerRegionIds(
    serializedHyperGraph.ports,
  )
  const planByRegionId = buildSplitPlans(serializedHyperGraph, {
    minViaPadDiameter,
    portById,
    preloadedCrossLayerRegionIds,
    targetRegionIds: input.targetRegionIds,
  })
  if (planByRegionId.size === 0) return

  const pointIdsBySplitId = rewritePortsAndCollectPointIds(
    serializedHyperGraph,
    { planByRegionId, portById },
  )
  const assignmentsBySplitId = partitionRegionAssignmentsBySplitId(
    planByRegionId,
    portById,
  )
  const endpointSplitIds = rewriteConnectionsAndCollectEndpoints(
    serializedHyperGraph.connections ?? [],
    {
      solvedRoutes: serializedHyperGraph.solvedRoutes ?? [],
      portById,
      planByRegionId,
    },
  )

  serializedHyperGraph.regions = serializedHyperGraph.regions.flatMap(
    (region): SerializedRegion[] => {
      const plan = planByRegionId.get(region.regionId)
      if (!plan) return [region]
      return createSplitRegionsForPlan({
        plan,
        pointIdsBySplitId,
        assignmentsBySplitId,
        endpointSplitIds,
      })
    },
  )
}
