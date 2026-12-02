import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { PreloadedTracePortAssignment } from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"
import type {
  InputNodeWithPortPoints,
  InputPortPoint,
} from "lib/solvers/PortPointPathingSolver/PortPointPathingSolver"
import {
  type CapacityMeshNodeId,
  type NetId as SrjNetId,
  getConnectionPointLayers,
} from "lib/types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import type {
  TinyHyperGraphSectionPipelineInput,
  TinyHyperGraphSectionSolverOptions,
  TinyHyperGraphSolverOptions,
} from "tiny-hypergraph/lib/index"
import type {
  ConnectionHg,
  ConnectionHgWithSimpleRouteConnection,
  HgPortPointPathingSolverParams,
} from "../hgportpointpathingsolver/types"
import {
  type TinyRouteNetIndexer,
  createTinyRouteNetIndexer,
} from "./createTinyRouteNetIndexer"
import { getRegionNetIdByRegionId } from "./getRegionNetIdByRegionId"
import {
  type PreloadedTraceConnectionId,
  type PreloadedTraceSectionMetadata,
  hasPreloadedTraceSectionMetadata,
  serializePreloadedTraceAssignments,
} from "./serializePreloadedTraceAssignments"

export type RouteMetadata = {
  connectionId: string
  isFixed?: boolean
  mutuallyConnectedNetworkId: string
  startRegionId?: string
  endRegionId?: string
  simpleRouteConnection?: HgPortPointPathingSolverParams["connections"][number]["simpleRouteConnection"]
  preloadedTraceSection?: PreloadedTraceSectionMetadata
}

export type PreloadedTraceSegmentBaseline = ReadonlyMap<
  PreloadedTraceConnectionId,
  ReadonlySet<string>
>

type TinyBounds = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export type TinyRegionMetadata = {
  capacityMeshNodeId?: CapacityMeshNodeId
  bounds?: TinyBounds
  netId?: number
  NetId?: number
  serializedRegionId?: string
  _assignableVia?: boolean
  _isComponentTopologyNode?: boolean
  _hasMultiLayerEndpoint?: boolean
  _isVirtualOffboard?: boolean
  _connectedTo?: string[]
  _qfpRegionType?: InputNodeWithPortPoints["_qfpRegionType"]
  _isNarrowQfpPadGap?: boolean
  _offBoardConnectionId?: string
}

export type TinyPortMetadata = {
  portId?: string
  serializedPortId?: string
  x?: number
  y?: number
  z?: number
  pcb_port_id?: string
  prevPortPointId?: string
  nextPortPointId?: string
  distToCentermostPortOnZ?: number
  cramped?: boolean
  _tinyTerminal?: boolean
  tinyHypergraphPortPenalty?: number
  duplicatedFromPortId?: string
  _preloadedFixedNetIds?: string[]
  _preloadedCopperNetIds?: SrjNetId[]
  _preloadedTracePortAssignments?: PreloadedTracePortAssignment[]
}

export type LoadedTinyGraph = {
  topology: {
    portCount: number
    portMetadata?: TinyPortMetadata[]
    regionMetadata?: Array<TinyRegionMetadata & { _tinyTerminalNetId?: string }>
  }
  problem: {
    routeMetadata?: RouteMetadata[]
    routeNet: Int32Array
    regionNetId: Int32Array
    portReservationNetId?: Int32Array
    portPenalty?: Float64Array
    metadataPortPenaltiesApplied?: boolean
  }
}

export type TinyPipelineInputParams = {
  serializedHyperGraph: SerializedHyperGraph
  effort: number
  minViaPadDiameter?: number
  enablePartialRip?: boolean
  partialRipEligibilityCount?: number
}

type SerializedTinyRegion = SerializedHyperGraph["regions"][number]
type SerializedTinyPort = SerializedHyperGraph["ports"][number]
type SerializedTinyConnection = NonNullable<
  SerializedHyperGraph["connections"]
>[number]
type SerializedTinySolvedRoute = NonNullable<
  SerializedHyperGraph["solvedRoutes"]
>[number]
export type TinyRouteConnection = ConnectionHgWithSimpleRouteConnection
type TinyHypergraphInput = Omit<
  HgPortPointPathingSolverParams,
  "connections"
> & {
  connections: TinyRouteConnection[]
}

type TerminalSynthesisContext = {
  connection: TinyRouteConnection
  getNetIndex: TinyRouteNetIndexer
  layerCount: number
  preserveTerminalPcbPortIds?: boolean
  regions: SerializedTinyRegion[]
  ports: SerializedTinyPort[]
  solvedRoutes: SerializedTinySolvedRoute[]
  serializedRegionById: ReadonlyMap<string, SerializedTinyRegion>
}

const TINY_TERMINAL_REGION_SIZE = 1e-6

const TINY_SOLVE_GRAPH_BASE_OPTIONS: TinyHyperGraphSolverOptions = {
  DISTANCE_TO_COST: 0.05,
  RIP_THRESHOLD_START: 0.05,
  RIP_THRESHOLD_END: 0.8,
  RIP_CONGESTION_REGION_COST_FACTOR: 0.1,
  ACCEPT_BEST_SOLUTION_ON_TIMEOUT: true,
  GREEDY_FINAL_ROUTE_ITERS: 4,
  PARTIAL_RIP_MIN_ROUTE_COUNT: 100,
  PARTIAL_RIP_MAX_ROUTE_COUNT: 350,
  PARTIAL_RIP_MAX_ATTEMPTS: 7,
  PARTIAL_RIP_WARMUP_FULL_RIP_ATTEMPTS: 1,
  PARTIAL_RIP_COMPLEXITY_SELECTION_MIN_ROUTE_COUNT: 100,
  PARTIAL_RIP_TARGET_MAX_COST_IMPROVEMENT_RATIO: 0.02,
  // Prevent downstream segment simplification from buying lower trace count at
  // the cost of a sharp regional congestion spike.
  PARTIAL_RIP_MAX_REGION_COST_GROWTH_RATIO: 0.05,
  PARTIAL_RIP_MAX_TOTAL_COST_GROWTH_RATIO: 0.1,
}

const TINY_SECTION_SOLVER_BASE_OPTIONS: TinyHyperGraphSectionSolverOptions = {
  DISTANCE_TO_COST: 0.05,
  RIP_THRESHOLD_START: 0.05,
  RIP_THRESHOLD_END: 0.8,
  RIP_CONGESTION_REGION_COST_FACTOR: 0.1,
  ACCEPT_BEST_SOLUTION_ON_TIMEOUT: true,
  GREEDY_FINAL_ROUTE_ITERS: 4,
  MAX_RIPS_WITHOUT_MAX_REGION_COST_IMPROVEMENT: 6,
  EXTRA_RIPS_AFTER_BEATING_BASELINE_MAX_REGION_COST: Number.POSITIVE_INFINITY,
}

export const asTinyRegionMetadata = (metadata: unknown): TinyRegionMetadata => {
  if (typeof metadata === "object" && metadata !== null) {
    return metadata as TinyRegionMetadata
  }
  return {}
}

export const asTinyPortMetadata = (metadata: unknown): TinyPortMetadata => {
  if (typeof metadata === "object" && metadata !== null) {
    return metadata as TinyPortMetadata
  }
  return {}
}

export const getEffortScale = (effort: number): number => {
  if (!Number.isFinite(effort) || effort <= 1e-2) {
    return 1e-2
  }
  return effort
}

export const getTinyViaSizeOptions = (
  minViaPadDiameter?: number,
): Pick<TinyHyperGraphSolverOptions, "minViaPadDiameter"> => {
  if (Number.isFinite(minViaPadDiameter)) {
    return { minViaPadDiameter }
  }
  return {}
}

const getTinyHyperGraphSolveGraphOptions = (params: {
  effort: number
  portCount: number
  minViaPadDiameter?: number
}): TinyHyperGraphSolverOptions => {
  const effortScale = getEffortScale(params.effort)
  // Scale iteration budget on dense boards so large port graphs settle before timeout.
  const graphScale = Math.max(1, Math.floor(params.portCount / 125_000))
  return {
    ...TINY_SOLVE_GRAPH_BASE_OPTIONS,
    ...getTinyViaSizeOptions(params.minViaPadDiameter),
    OWNED_REGIONAL_HOP_FRONTIER: true,
    USE_SPARSE_CANDIDATE_STORAGE: false,
    RIP_THRESHOLD_RAMP_ATTEMPTS: Math.ceil(10 * effortScale),
    MAX_ITERATIONS: Math.ceil(2_000_000 * effortScale * graphScale),
  }
}

const getTinyHyperGraphSectionSolverOptions = (params: {
  effort: number
  minViaPadDiameter?: number
}): TinyHyperGraphSectionSolverOptions => {
  const effortScale = getEffortScale(params.effort)
  return {
    ...TINY_SECTION_SOLVER_BASE_OPTIONS,
    ...getTinyViaSizeOptions(params.minViaPadDiameter),
    USE_SPARSE_CANDIDATE_STORAGE: false,
    RIP_THRESHOLD_RAMP_ATTEMPTS: Math.ceil(16 * effortScale),
    MAX_ITERATIONS: Math.ceil(1_000_000 * effortScale),
  }
}

export const getTinyHyperGraphPipelineInput = (
  params: TinyPipelineInputParams,
): TinyHyperGraphSectionPipelineInput => {
  const { serializedHyperGraph, effort, minViaPadDiameter } = params
  const enablePartialRip = params.enablePartialRip ?? true
  const routeCount = serializedHyperGraph.connections?.length ?? 0
  const eligibilityCount = params.partialRipEligibilityCount ?? routeCount
  const minPartialRipRouteCount =
    TINY_SOLVE_GRAPH_BASE_OPTIONS.PARTIAL_RIP_MIN_ROUTE_COUNT ?? 0
  const maxPartialRipRouteCount =
    TINY_SOLVE_GRAPH_BASE_OPTIONS.PARTIAL_RIP_MAX_ROUTE_COUNT ??
    Number.POSITIVE_INFINITY
  const enablePartialRipForGraph =
    enablePartialRip &&
    eligibilityCount >= minPartialRipRouteCount &&
    eligibilityCount <= maxPartialRipRouteCount

  return {
    serializedHyperGraph,
    createSectionMask: ({ topology }) => new Int8Array(topology.portCount),
    solveGraphOptions: {
      ...getTinyHyperGraphSolveGraphOptions({
        effort,
        portCount: serializedHyperGraph.ports.length,
        minViaPadDiameter,
      }),
      ...(enablePartialRipForGraph
        ? {
            PARTIAL_RIP_MIN_ROUTE_COUNT: 0,
            PARTIAL_RIP_MAX_ROUTE_COUNT: Number.POSITIVE_INFINITY,
            PARTIAL_RIP_COMPLEXITY_SELECTION_MIN_ROUTE_COUNT: 0,
          }
        : {
            PARTIAL_RIP_ENABLED: false,
            OUTSIDE_IN_ROUTING: false,
          }),
    },
    sectionSolverOptions: {
      ...getTinyHyperGraphSectionSolverOptions({ effort, minViaPadDiameter }),
    },
  }
}

export const getTinyHyperGraphPipelineMaxIterations = (
  inputProblem: TinyHyperGraphSectionPipelineInput,
): number => {
  const solveMax = inputProblem.solveGraphOptions?.MAX_ITERATIONS ?? 1_000_000
  const sectionMax =
    inputProblem.sectionSolverOptions?.MAX_ITERATIONS ?? 1_000_000
  return solveMax + sectionMax + 1_000_000
}

const getSharedConnectionZ = (params: {
  routeMetadata: RouteMetadata
  endpointIndex: 0 | 1
  fallbackZ: number
  regionAvailableZ: number[]
  layerCount: number
}): number => {
  const point =
    params.routeMetadata.simpleRouteConnection?.pointsToConnect[
      params.endpointIndex
    ]
  if (!point) {
    return params.fallbackZ
  }
  const pointZLayers = new Set(
    getConnectionPointLayers(point).map((layerName) =>
      mapLayerNameToZ(layerName, params.layerCount),
    ),
  )
  const sharedZ = params.regionAvailableZ.find((z) => pointZLayers.has(z))
  return sharedZ ?? params.fallbackZ
}

const toSerializedRegionData = (
  region: HgPortPointPathingSolverParams["graph"]["regions"][number],
  netId?: number,
): SerializedTinyRegion["d"] => {
  const regionMetadata = region.d as typeof region.d & TinyRegionMetadata
  const bounds = regionMetadata.bounds

  return {
    capacityMeshNodeId: region.d.capacityMeshNodeId,
    center: {
      x: region.d.center.x,
      y: region.d.center.y,
    },
    width: region.d.width,
    height: region.d.height,
    availableZ: [...region.d.availableZ],
    ...(bounds
      ? {
          bounds: {
            minX: bounds.minX,
            maxX: bounds.maxX,
            minY: bounds.minY,
            maxY: bounds.maxY,
          },
        }
      : {}),
    _assignableVia: regionMetadata._assignableVia,
    _isComponentTopologyNode: regionMetadata._isComponentTopologyNode,
    _isVirtualOffboard: regionMetadata._isVirtualOffboard,
    _connectedTo:
      region.d._connectedTo === undefined
        ? undefined
        : [...region.d._connectedTo],
    _containsObstacle: region.d._containsObstacle,
    _containsTarget: region.d._containsTarget,
    _offBoardConnectionId: region.d._offBoardConnectionId,
    _offBoardConnectedCapacityMeshNodeIds:
      region.d._offBoardConnectedCapacityMeshNodeIds === undefined
        ? undefined
        : [...region.d._offBoardConnectedCapacityMeshNodeIds],
    _qfpRegionType: regionMetadata._qfpRegionType,
    _isNarrowQfpPadGap: regionMetadata._isNarrowQfpPadGap,
    ...(netId !== undefined ? { netId } : {}),
  }
}

const toSerializedPortData = (
  port: HgPortPointPathingSolverParams["graph"]["ports"][number],
): SerializedTinyPort["d"] => {
  const portMetadata = port.d as typeof port.d & TinyPortMetadata
  return {
    portId: port.d.portId,
    x: port.d.x,
    y: port.d.y,
    z: port.d.z,
    prevPortPointId: portMetadata.prevPortPointId,
    nextPortPointId: portMetadata.nextPortPointId,
    distToCentermostPortOnZ: port.d.distToCentermostPortOnZ,
    tinyHypergraphPortPenalty: port.d.tinyHypergraphPortPenalty,
    cramped: port.d.cramped,
    _preloadedFixedNetIds: port.d._preloadedFixedNetIds,
    _preloadedCopperNetIds: port.d._preloadedCopperNetIds,
    _preloadedTracePortAssignments: port.d._preloadedTracePortAssignments,
  }
}

export const getTinyRouteConnectionsOrThrow = (
  connections: ConnectionHg[],
): TinyRouteConnection[] => {
  return connections.map((connection) => {
    const simpleRouteConnection = connection.simpleRouteConnection
    if (!simpleRouteConnection) {
      throw new Error(
        `TinyHypergraphPortPointPathingSolver requires a SimpleRouteConnection for "${connection.connectionId}"`,
      )
    }
    const mutuallyConnectedNetworkId = connection.mutuallyConnectedNetworkId
    if (!mutuallyConnectedNetworkId) {
      throw new Error(
        `TinyHypergraphPortPointPathingSolver requires a net ID for "${connection.connectionId}"`,
      )
    }
    return {
      ...connection,
      mutuallyConnectedNetworkId,
      simpleRouteConnection,
    }
  })
}

const appendTerminalEndpoint = (params: {
  terminalRegionId: string
  terminalPortId: string
  hostRegion: TinyRouteConnection["startRegion"]
  point: { x: number; y: number; pcb_port_id?: string } | undefined
  z: number
  netId: string
  routeNetIndex: number
  preserveTerminalPcbPortIds?: boolean
  regions: SerializedTinyRegion[]
  ports: SerializedTinyPort[]
  serializedRegionById: ReadonlyMap<string, SerializedTinyRegion>
}): void => {
  const x = params.point?.x ?? params.hostRegion.d.center.x
  const y = params.point?.y ?? params.hostRegion.d.center.y
  params.regions.push({
    regionId: params.terminalRegionId,
    pointIds: [params.terminalPortId],
    d: {
      capacityMeshNodeId: params.terminalRegionId,
      center: { x, y },
      width: TINY_TERMINAL_REGION_SIZE,
      height: TINY_TERMINAL_REGION_SIZE,
      availableZ: [params.z],
      _containsTarget: true,
      _tinyTerminal: true,
      _tinyTerminalNetId: params.netId,
      netId: params.routeNetIndex,
    },
  })
  params.ports.push({
    portId: params.terminalPortId,
    region1Id: params.hostRegion.regionId,
    region2Id: params.terminalRegionId,
    d: {
      portId: params.terminalPortId,
      x,
      y,
      z: params.z,
      distToCentermostPortOnZ: 0,
      _tinyTerminal: true,
      ...(params.preserveTerminalPcbPortIds && params.point?.pcb_port_id
        ? { pcb_port_id: params.point.pcb_port_id }
        : {}),
    },
  })
  params.serializedRegionById
    .get(params.hostRegion.regionId)
    ?.pointIds.push(params.terminalPortId)
}

const countSharedEndpointZLayers = (
  point: Parameters<typeof getConnectionPointLayers>[0],
  context: { regionAvailableZ: readonly number[]; layerCount: number },
): number => {
  const pointZSet = new Set(
    getConnectionPointLayers(point).map((layerName) =>
      mapLayerNameToZ(layerName, context.layerCount),
    ),
  )
  return context.regionAvailableZ.filter((z) => pointZSet.has(z)).length
}

const markHostRegionIfMultiLayerEndpoint = (
  point: Parameters<typeof getConnectionPointLayers>[0] | undefined,
  context: {
    hostRegion: TinyRouteConnection["startRegion"]
    layerCount: number
    serializedRegionById: ReadonlyMap<string, SerializedTinyRegion>
  },
): void => {
  if (!point) return
  const sharedLayerCount = countSharedEndpointZLayers(point, {
    regionAvailableZ: context.hostRegion.d.availableZ,
    layerCount: context.layerCount,
  })
  if (sharedLayerCount < 2) return
  const hostRegion = context.serializedRegionById.get(
    context.hostRegion.regionId,
  )
  if (hostRegion?.d) {
    hostRegion.d._hasMultiLayerEndpoint = true
  }
}

const appendConnectionTerminals = (context: TerminalSynthesisContext): void => {
  const { connection } = context
  const routeMetadata: RouteMetadata = {
    connectionId: connection.connectionId,
    mutuallyConnectedNetworkId: connection.mutuallyConnectedNetworkId,
    simpleRouteConnection: connection.simpleRouteConnection,
  }
  const routeNetIndex = context.getNetIndex(routeMetadata)
  const startZ = getSharedConnectionZ({
    routeMetadata,
    endpointIndex: 0,
    fallbackZ: connection.startRegion.d.availableZ[0] ?? 0,
    regionAvailableZ: connection.startRegion.d.availableZ,
    layerCount: context.layerCount,
  })
  const endZ = getSharedConnectionZ({
    routeMetadata,
    endpointIndex: 1,
    fallbackZ: connection.endRegion.d.availableZ[0] ?? 0,
    regionAvailableZ: connection.endRegion.d.availableZ,
    layerCount: context.layerCount,
  })
  const startTerminalPortId = `tiny-terminal:start-port:${connection.connectionId}`
  const endTerminalPortId = `tiny-terminal:end-port:${connection.connectionId}`
  const startPoint = routeMetadata.simpleRouteConnection?.pointsToConnect[0]
  const endPoint = routeMetadata.simpleRouteConnection?.pointsToConnect[1]
  markHostRegionIfMultiLayerEndpoint(startPoint, {
    hostRegion: connection.startRegion,
    layerCount: context.layerCount,
    serializedRegionById: context.serializedRegionById,
  })
  markHostRegionIfMultiLayerEndpoint(endPoint, {
    hostRegion: connection.endRegion,
    layerCount: context.layerCount,
    serializedRegionById: context.serializedRegionById,
  })

  appendTerminalEndpoint({
    terminalRegionId: `tiny-terminal:start-region:${connection.connectionId}`,
    terminalPortId: startTerminalPortId,
    hostRegion: connection.startRegion,
    point: startPoint,
    z: startZ,
    netId: connection.mutuallyConnectedNetworkId,
    routeNetIndex,
    preserveTerminalPcbPortIds: context.preserveTerminalPcbPortIds,
    regions: context.regions,
    ports: context.ports,
    serializedRegionById: context.serializedRegionById,
  })
  appendTerminalEndpoint({
    terminalRegionId: `tiny-terminal:end-region:${connection.connectionId}`,
    terminalPortId: endTerminalPortId,
    hostRegion: connection.endRegion,
    point: endPoint,
    z: endZ,
    netId: connection.mutuallyConnectedNetworkId,
    routeNetIndex,
    preserveTerminalPcbPortIds: context.preserveTerminalPcbPortIds,
    regions: context.regions,
    ports: context.ports,
    serializedRegionById: context.serializedRegionById,
  })

  context.solvedRoutes.push({
    connection: { connectionId: connection.connectionId },
    path: [{ portId: startTerminalPortId }, { portId: endTerminalPortId }],
  } as SerializedTinySolvedRoute)
}

/**
 * Serializes the HG routing problem for `tiny-hypergraph`, attaches synthetic
 * single-point endpoint terminals, materializes preloaded copper occupancy, and
 * splits multi-layer cells smaller than a via pad into per-layer regions.
 */
export const buildSerializedTinyGraph = (
  params: TinyHypergraphInput,
): SerializedHyperGraph => {
  const getNetIndex = createTinyRouteNetIndexer()
  const regionNetIdByRegionId = getRegionNetIdByRegionId({
    params,
    getNetIndex,
  })
  const regions: SerializedHyperGraph["regions"] = params.graph.regions.map(
    (region) => ({
      regionId: region.regionId,
      pointIds: region.ports.map((port) => port.d.portId),
      d: toSerializedRegionData(
        region,
        regionNetIdByRegionId.get(region.regionId),
      ),
    }),
  )
  const serializedRegionById = new Map<string, SerializedTinyRegion>()
  for (const region of regions) {
    if (!serializedRegionById.has(region.regionId)) {
      serializedRegionById.set(region.regionId, region)
    }
  }
  const ports: SerializedHyperGraph["ports"] = params.graph.ports.map(
    (port) => ({
      portId: port.d.portId,
      region1Id: port.region1.regionId,
      region2Id: port.region2.regionId,
      d: toSerializedPortData(port),
    }),
  )
  const connections: SerializedTinyConnection[] = params.connections.map(
    (connection) => ({
      connectionId: connection.connectionId,
      mutuallyConnectedNetworkId: connection.mutuallyConnectedNetworkId,
      startRegionId: connection.startRegion.regionId,
      endRegionId: connection.endRegion.regionId,
      simpleRouteConnection: connection.simpleRouteConnection,
    }),
  )
  const solvedRoutes: SerializedTinySolvedRoute[] = []
  for (const connection of params.connections) {
    appendConnectionTerminals({
      connection,
      getNetIndex,
      layerCount: params.layerCount,
      preserveTerminalPcbPortIds: params.preserveTerminalPcbPortIds,
      regions,
      ports,
      solvedRoutes,
      serializedRegionById,
    })
  }

  const serializedHyperGraph = {
    regions,
    ports,
    connections,
    solvedRoutes,
  } satisfies SerializedHyperGraph
  serializePreloadedTraceAssignments(serializedHyperGraph)
  return serializedHyperGraph
}

export const capturePreloadedTraceSegmentBaseline = (
  serializedHyperGraph: SerializedHyperGraph,
): PreloadedTraceSegmentBaseline => {
  const segmentKeysByConnectionId = new Map<
    PreloadedTraceConnectionId,
    Set<string>
  >()
  for (const connection of serializedHyperGraph.connections ?? []) {
    if (!hasPreloadedTraceSectionMetadata(connection)) continue
    segmentKeysByConnectionId.set(connection.connectionId, new Set<string>())
  }

  for (const region of serializedHyperGraph.regions) {
    const canonicalRegionId =
      asTinyRegionMetadata(region.d).capacityMeshNodeId ?? region.regionId
    for (const assignment of region.assignments ?? []) {
      const segmentKeys = segmentKeysByConnectionId.get(
        assignment.connectionId as PreloadedTraceConnectionId,
      )
      if (!segmentKeys) continue
      const [firstPortId, secondPortId] =
        assignment.regionPort1Id <= assignment.regionPort2Id
          ? [assignment.regionPort1Id, assignment.regionPort2Id]
          : [assignment.regionPort2Id, assignment.regionPort1Id]
      segmentKeys.add(
        JSON.stringify([canonicalRegionId, firstPortId, secondPortId]),
      )
    }
  }

  return segmentKeysByConnectionId
}

const toInputPortPoint = (
  serializedPort: SerializedTinyPort,
  serializedRegionById: ReadonlyMap<string, SerializedTinyRegion>,
): InputPortPoint => {
  const portMetadata = asTinyPortMetadata(serializedPort.d)
  const region1Metadata = asTinyRegionMetadata(
    serializedRegionById.get(serializedPort.region1Id)?.d,
  )
  const region2Metadata = asTinyRegionMetadata(
    serializedRegionById.get(serializedPort.region2Id)?.d,
  )
  const connectsToOffBoardNode = Boolean(
    region1Metadata._offBoardConnectionId ??
      region2Metadata._offBoardConnectionId,
  )

  return {
    portPointId: serializedPort.portId,
    x: Number(portMetadata.x ?? 0),
    y: Number(portMetadata.y ?? 0),
    z: Number(portMetadata.z ?? 0),
    prevPortPointId:
      typeof portMetadata.prevPortPointId === "string"
        ? portMetadata.prevPortPointId
        : undefined,
    nextPortPointId:
      typeof portMetadata.nextPortPointId === "string"
        ? portMetadata.nextPortPointId
        : undefined,
    connectionNodeIds: [
      region1Metadata.capacityMeshNodeId ?? serializedPort.region1Id,
      region2Metadata.capacityMeshNodeId ?? serializedPort.region2Id,
    ],
    distToCentermostPortOnZ: Number(portMetadata.distToCentermostPortOnZ ?? 0),
    cramped: Boolean(portMetadata.cramped),
    connectsToOffBoardNode,
  }
}

const collectSerializedPointIdsByNodeId = (
  regions: readonly SerializedTinyRegion[],
): Map<CapacityMeshNodeId, string[]> => {
  const pointIdsByNodeId = new Map<CapacityMeshNodeId, Set<string>>()
  for (const region of regions) {
    const nodeId = asTinyRegionMetadata(region.d).capacityMeshNodeId
    if (!nodeId) continue
    let pointIds = pointIdsByNodeId.get(nodeId)
    if (!pointIds) {
      pointIds = new Set<string>()
      pointIdsByNodeId.set(nodeId, pointIds)
    }
    for (const pointId of region.pointIds) {
      pointIds.add(pointId)
    }
  }
  return new Map(
    [...pointIdsByNodeId.entries()].map(([nodeId, pointIds]) => [
      nodeId,
      [...pointIds],
    ]),
  )
}

export const buildInputNodesWithPortPoints = (
  params: HgPortPointPathingSolverParams,
  serializedHyperGraph: SerializedHyperGraph,
): InputNodeWithPortPoints[] => {
  const serializedRegionById = new Map(
    serializedHyperGraph.regions.map((region) => [region.regionId, region]),
  )
  const serializedPortById = new Map(
    serializedHyperGraph.ports.map((port) => [port.portId, port]),
  )
  const pointIdsByNodeId = collectSerializedPointIdsByNodeId(
    serializedHyperGraph.regions,
  )

  return params.graph.regions.map((region): InputNodeWithPortPoints => {
    const regionMetadata = region.d as typeof region.d & TinyRegionMetadata
    const candidatePortIds =
      pointIdsByNodeId.get(region.d.capacityMeshNodeId) ??
      region.ports.map((port) => port.d.portId)
    const portPoints = candidatePortIds
      .map((portId) => serializedPortById.get(portId))
      .filter(
        (port): port is SerializedTinyPort =>
          port !== undefined && !asTinyPortMetadata(port.d)._tinyTerminal,
      )
      .map((port) => toInputPortPoint(port, serializedRegionById))

    return {
      capacityMeshNodeId: region.d.capacityMeshNodeId,
      center: region.d.center,
      width: region.d.width,
      height: region.d.height,
      portPoints,
      availableZ: region.d.availableZ,
      _containsObstacle: region.d._containsObstacle,
      _containsTarget: region.d._containsTarget,
      _offBoardConnectionId: region.d._offBoardConnectionId,
      _offBoardConnectedCapacityMeshNodeIds:
        region.d._offBoardConnectedCapacityMeshNodeIds,
      _qfpRegionType: regionMetadata._qfpRegionType,
      _isNarrowQfpPadGap: regionMetadata._isNarrowQfpPadGap,
    }
  })
}
