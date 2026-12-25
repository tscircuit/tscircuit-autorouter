import { pointToBoxDistance } from "@tscircuit/math-utils"
import type {
  AnyCircuitElement,
  PcbBoard,
  PcbTrace,
  PcbVia,
} from "circuit-json"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { getViaLayers } from "high-density-repair03/lib"
import { Obstacle, SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { HighDensityRoute } from "lib/types/high-density-types"
import { getConnectionPointLayers } from "lib/types/srj-types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import type { LayerName } from "lib/utils/mapZToLayerName"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import RBush from "rbush"
import { getSrjWithImportedPadPortIds } from "./getSrjWithImportedPadPortIds"

type RouteEndpoint = {
  x: number
  y: number
  layers: string[]
}

type IndexedObstacle = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  obstacle: Obstacle
  originalIndex: number
}

const CONNECTION_POINT_TOLERANCE = 1e-6

type IndexedConnectionPoint = {
  connectionIndex: number
  pointIndex: number
  pcbPortId: string
  x: number
  y: number
}

const getConnectionPointCellKey = (x: number, y: number): string =>
  `${Math.floor(x / CONNECTION_POINT_TOLERANCE)},${Math.floor(y / CONNECTION_POINT_TOLERANCE)}`

/**
 * Convert a simplified PCB trace from the autorouter to a circuit-json compatible PCB trace
 */
function convertSimplifiedPcbTraceToCircuitJson(
  simplifiedTrace: SimplifiedPcbTrace,
  connectionName: string,
): PcbTrace {
  return {
    type: "pcb_trace",
    pcb_trace_id: simplifiedTrace.pcb_trace_id,
    source_trace_id: connectionName,
    route: simplifiedTrace.route
      .map((segment) => {
        if (segment.route_type === "wire") {
          if (!isLayerName(segment.layer)) return null
          const startPcbPortId =
            "start_pcb_port_id" in segment &&
            typeof segment.start_pcb_port_id === "string"
              ? segment.start_pcb_port_id
              : undefined
          const endPcbPortId =
            "end_pcb_port_id" in segment &&
            typeof segment.end_pcb_port_id === "string"
              ? segment.end_pcb_port_id
              : undefined
          return {
            route_type: "wire" as const,
            x: segment.x,
            y: segment.y,
            width: segment.width,
            layer: segment.layer,
            ...(startPcbPortId ? { start_pcb_port_id: startPcbPortId } : {}),
            ...(endPcbPortId ? { end_pcb_port_id: endPcbPortId } : {}),
          }
        } else if (segment.route_type === "via") {
          if (
            !isLayerName(segment.from_layer) ||
            !isLayerName(segment.to_layer)
          ) {
            return null
          }
          return {
            route_type: "via" as const,
            x: segment.x,
            y: segment.y,
            from_layer: segment.from_layer,
            to_layer: segment.to_layer,
          }
        } else {
          // jumper/through_obstacle - skip for now as circuit-json doesn't support these route types
          return null
        }
      })
      .filter((segment) => segment !== null),
  }
}

/**
 * Convert a high density route from the autorouter to circuit-json compatible PCB traces.
 * When a route contains jumpers, it splits into multiple disjoint traces that share the
 * same source_trace_id (since they're electrically connected through the jumper component).
 */
function convertHdRouteToCircuitJsonTraces(
  hdRoute: HighDensityRoute,
  baseId: string,
  connectionName: string,
  layerCount: number,
  width = 0.1,
): PcbTrace[] {
  const traces: PcbTrace[] = []

  // If no jumpers, return single trace
  if (!hdRoute.jumpers || hdRoute.jumpers.length === 0) {
    return [
      {
        type: "pcb_trace",
        pcb_trace_id: baseId,
        source_trace_id: connectionName,
        route: hdRoute.route.map((point, index) => {
          const isFirstPoint = index === 0
          const isLastPoint = index === hdRoute.route.length - 1
          return {
            route_type: "wire",
            x: point.x,
            y: point.y,
            width: point.traceThickness ?? width,
            layer: mapZToLayerName(point.z, layerCount),
            ...(isFirstPoint && (point as any).pcb_port_id
              ? { start_pcb_port_id: (point as any).pcb_port_id }
              : {}),
            ...(isLastPoint && (point as any).pcb_port_id
              ? { end_pcb_port_id: (point as any).pcb_port_id }
              : {}),
          }
        }),
      },
    ]
  }

  // Build a set of jumper endpoint indices (where we need to split the trace)
  // Each jumper creates a "gap" in the trace
  const jumperEndpoints: Array<{
    startIdx: number
    endIdx: number
  }> = []

  for (const jumper of hdRoute.jumpers) {
    let startIdx = -1
    let endIdx = -1

    for (let i = 0; i < hdRoute.route.length; i++) {
      const p = hdRoute.route[i]
      if (
        Math.abs(p.x - jumper.start.x) < 0.01 &&
        Math.abs(p.y - jumper.start.y) < 0.01
      ) {
        startIdx = i
      }
      if (
        Math.abs(p.x - jumper.end.x) < 0.01 &&
        Math.abs(p.y - jumper.end.y) < 0.01
      ) {
        endIdx = i
      }
    }

    if (startIdx !== -1 && endIdx !== -1) {
      // Ensure startIdx < endIdx
      if (startIdx > endIdx) {
        ;[startIdx, endIdx] = [endIdx, startIdx]
      }
      jumperEndpoints.push({ startIdx, endIdx })
    }
  }

  // Sort jumper endpoints by startIdx
  jumperEndpoints.sort((a, b) => a.startIdx - b.startIdx)

  // Split the route into segments between jumpers
  let currentStart = 0
  let traceIndex = 0

  for (const { startIdx, endIdx } of jumperEndpoints) {
    // Create trace from currentStart to startIdx (inclusive)
    if (startIdx >= currentStart) {
      const segmentPoints = hdRoute.route.slice(currentStart, startIdx + 1)
      if (segmentPoints.length > 0) {
        traces.push({
          type: "pcb_trace",
          pcb_trace_id: `${baseId}_${traceIndex}`,
          source_trace_id: connectionName,
          route: segmentPoints.map((point, index) => {
            const isFirstPoint = index === 0 && currentStart === 0
            const isLastPoint = false // Not the overall last point
            return {
              route_type: "wire",
              x: point.x,
              y: point.y,
              width: point.traceThickness ?? width,
              layer: mapZToLayerName(point.z, layerCount),
              ...(isFirstPoint && (point as any).pcb_port_id
                ? { start_pcb_port_id: (point as any).pcb_port_id }
                : {}),
            }
          }),
        })
        traceIndex++
      }
    }
    // Skip from startIdx to endIdx (this is the jumper segment)
    currentStart = endIdx
  }

  // Create final trace from last jumper end to route end
  if (currentStart < hdRoute.route.length) {
    const segmentPoints = hdRoute.route.slice(currentStart)
    if (segmentPoints.length > 0) {
      const isLastSegment = true
      traces.push({
        type: "pcb_trace",
        pcb_trace_id: `${baseId}_${traceIndex}`,
        source_trace_id: connectionName,
        route: segmentPoints.map((point, index) => {
          const isLastPoint =
            isLastSegment && index === segmentPoints.length - 1
          return {
            route_type: "wire",
            x: point.x,
            y: point.y,
            width: point.traceThickness ?? width,
            layer: mapZToLayerName(point.z, layerCount),
            ...(isLastPoint && (point as any).pcb_port_id
              ? { end_pcb_port_id: (point as any).pcb_port_id }
              : {}),
          }
        }),
      })
    }
  }

  return traces
}

const getObstacleConnectivityIds = (obstacles: Obstacle[]) =>
  Array.from(new Set(obstacles.flatMap((obstacle) => obstacle.connectedTo)))

const getCircuitJsonMetadata = (obstacle: Obstacle) =>
  obstacle.circuitJsonMetadata ?? {}

const getSrjDeclaredPcbPortIds = ({
  connections,
  obstacles,
}: Pick<SimpleRouteJson, "connections" | "obstacles">): Set<string> =>
  new Set([
    ...connections.flatMap((connection) =>
      connection.pointsToConnect.flatMap((point) =>
        point.pcb_port_id ? [point.pcb_port_id] : [],
      ),
    ),
    ...obstacles.flatMap((obstacle) => {
      const pcbPortId = getCircuitJsonMetadata(obstacle).pcb_port_id
      return pcbPortId ? [pcbPortId] : []
    }),
  ])

declare const connectivityNetIdBrand: unique symbol
type ConnectivityNetId = string & {
  readonly [connectivityNetIdBrand]: "ConnectivityNetId"
}

declare const circuitJsonSourceTraceIdBrand: unique symbol
type CircuitJsonSourceTraceId = string & {
  readonly [circuitJsonSourceTraceIdBrand]: "CircuitJsonSourceTraceId"
}

declare const srjDeclaredConnectionReferenceBrand: unique symbol
type SrjDeclaredConnectionReference = string & {
  readonly [srjDeclaredConnectionReferenceBrand]: "SrjDeclaredConnectionReference"
}

type CircuitJsonSourceTraceIdBySrjDeclaredConnectionReference = ReadonlyMap<
  SrjDeclaredConnectionReference,
  CircuitJsonSourceTraceId
>

type CircuitJsonSourceTraceIdsByConnectivityNetId = ReadonlyMap<
  ConnectivityNetId,
  ReadonlySet<CircuitJsonSourceTraceId>
>

type CircuitJsonSourceTraceIdResolver = {
  connMap: ConnectivityMap
  circuitJsonSourceTraceIdBySrjDeclaredConnectionReference: CircuitJsonSourceTraceIdBySrjDeclaredConnectionReference
  circuitJsonSourceTraceIdsByConnectivityNetId: CircuitJsonSourceTraceIdsByConnectivityNetId
}

const getCircuitJsonSourceTraceId = (
  connection: SimpleRouteJson["connections"][number],
): CircuitJsonSourceTraceId =>
  (connection.__netConnectionName ??
    connection.__rootConnectionNames?.[0] ??
    connection.name) as CircuitJsonSourceTraceId

const getSrjDeclaredConnectionReferences = (
  connection: SimpleRouteJson["connections"][number],
): SrjDeclaredConnectionReference[] =>
  Array.from(
    new Set([
      connection.name,
      connection.__netConnectionName,
      ...(connection.__rootConnectionNames ?? []),
      ...connection.pointsToConnect.flatMap((point) => [
        point.pointId,
        point.pcb_port_id,
      ]),
    ]),
  ).filter((reference): reference is SrjDeclaredConnectionReference =>
    Boolean(reference),
  )

const createCircuitJsonSourceTraceIdResolver = (
  connections: SimpleRouteJson["connections"],
  connMap: ConnectivityMap,
): CircuitJsonSourceTraceIdResolver => {
  const circuitJsonSourceTraceIdBySrjDeclaredConnectionReference = new Map<
    SrjDeclaredConnectionReference,
    CircuitJsonSourceTraceId
  >()
  const ambiguousSrjDeclaredConnectionReferences =
    new Set<SrjDeclaredConnectionReference>()
  const circuitJsonSourceTraceIdsByConnectivityNetId = new Map<
    ConnectivityNetId,
    Set<CircuitJsonSourceTraceId>
  >()
  for (const connection of connections) {
    const sourceTraceId = getCircuitJsonSourceTraceId(connection)
    for (const reference of getSrjDeclaredConnectionReferences(connection)) {
      const existingSourceTraceId =
        circuitJsonSourceTraceIdBySrjDeclaredConnectionReference.get(reference)
      if (existingSourceTraceId && existingSourceTraceId !== sourceTraceId) {
        circuitJsonSourceTraceIdBySrjDeclaredConnectionReference.delete(
          reference,
        )
        ambiguousSrjDeclaredConnectionReferences.add(reference)
      } else if (!ambiguousSrjDeclaredConnectionReferences.has(reference)) {
        circuitJsonSourceTraceIdBySrjDeclaredConnectionReference.set(
          reference,
          sourceTraceId,
        )
      }
    }

    const connectivityNetId = connMap.getNetConnectedToId(connection.name)
    if (!connectivityNetId) continue
    const brandedConnectivityNetId = connectivityNetId as ConnectivityNetId
    const sourceTraceIds =
      circuitJsonSourceTraceIdsByConnectivityNetId.get(
        brandedConnectivityNetId,
      ) ?? new Set<CircuitJsonSourceTraceId>()
    sourceTraceIds.add(sourceTraceId)
    circuitJsonSourceTraceIdsByConnectivityNetId.set(
      brandedConnectivityNetId,
      sourceTraceIds,
    )
  }
  return {
    connMap,
    circuitJsonSourceTraceIdBySrjDeclaredConnectionReference,
    circuitJsonSourceTraceIdsByConnectivityNetId,
  }
}

const resolveCircuitJsonSourceTraceId = (
  resolver: CircuitJsonSourceTraceIdResolver,
  srjConnectivityId: string,
): CircuitJsonSourceTraceId | undefined => {
  const sourceTraceIdForDeclaredConnectionReference =
    resolver.circuitJsonSourceTraceIdBySrjDeclaredConnectionReference.get(
      srjConnectivityId as SrjDeclaredConnectionReference,
    )
  if (sourceTraceIdForDeclaredConnectionReference) {
    return sourceTraceIdForDeclaredConnectionReference
  }

  const connectivityNetId =
    resolver.connMap.getNetConnectedToId(srjConnectivityId) ??
    (resolver.connMap.netMap[srjConnectivityId] ? srjConnectivityId : undefined)
  if (!connectivityNetId) return undefined
  const sourceTraceIds =
    resolver.circuitJsonSourceTraceIdsByConnectivityNetId.get(
      connectivityNetId as ConnectivityNetId,
    )
  if (sourceTraceIds?.size !== 1) return undefined
  return sourceTraceIds.values().next().value
}

function getRouteEndpoints(
  route: SimplifiedPcbTrace | HighDensityRoute,
  srj: Pick<SimpleRouteJson, "layerCount" | "allowBlindAndBuriedVias">,
): RouteEndpoint[] {
  return [route.route[0], route.route[route.route.length - 1]].map(
    (segment, endpointIndex): RouteEndpoint => {
      const endpoint = endpointIndex === 0 ? "start" : "end"
      if ("route_type" in segment && segment.route_type === "jumper") {
        return { ...segment[endpoint], layers: [segment.layer] }
      }
      if (
        "route_type" in segment &&
        segment.route_type === "through_obstacle"
      ) {
        return {
          ...segment[endpoint],
          layers: [
            endpoint === "start" ? segment.from_layer : segment.to_layer,
          ],
        }
      }
      if ("x" in segment && "y" in segment) {
        const layers =
          "route_type" in segment
            ? segment.route_type === "via"
              ? getViaDrillLayers(
                  segment,
                  srj.layerCount,
                  srj.allowBlindAndBuriedVias === true,
                )
              : [segment.layer]
            : [mapZToLayerName(segment.z, srj.layerCount)]
        return { x: segment.x, y: segment.y, layers }
      }
      throw new Error("Cannot resolve route endpoint layers")
    },
  )
}

/**
 * Create source_trace elements from the SimpleRouteJson connections
 * These represent the logical connections between points
 */
function createSourceTraces(
  srj: SimpleRouteJson,
  hdRoutes: SimplifiedPcbTrace[] | HighDensityRoute[],
  sourceSrj = srj,
  sourceConnectivityMap?: ConnectivityMap,
): AnyCircuitElement[] {
  const sourceTraces: AnyCircuitElement[] = []
  const sourceTraceById = new Map<string, AnyCircuitElement>()
  const hdRouteByConnectionName = new Map<
    string,
    SimplifiedPcbTrace | HighDensityRoute
  >()
  for (const route of hdRoutes) {
    const connectionName =
      "connection_name" in route ? route.connection_name : route.connectionName
    if (!hdRouteByConnectionName.has(connectionName)) {
      hdRouteByConnectionName.set(connectionName, route)
    }
  }
  let obstacleIndex: RBush<IndexedObstacle> | undefined
  const getObstacleIndex = (): RBush<IndexedObstacle> => {
    if (!obstacleIndex) {
      obstacleIndex = new RBush<IndexedObstacle>().load(
        obstacles.map((obstacle, originalIndex) => ({
          minX: obstacle.center.x - obstacle.width / 2,
          minY: obstacle.center.y - obstacle.height / 2,
          maxX: obstacle.center.x + obstacle.width / 2,
          maxY: obstacle.center.y + obstacle.height / 2,
          obstacle,
          originalIndex,
        })),
      )
    }
    return obstacleIndex
  }
  const connections =
    sourceSrj === srj
      ? srj.connections
      : [...srj.connections, ...sourceSrj.connections]
  const obstacles = sourceSrj === srj ? srj.obstacles : sourceSrj.obstacles
  const circuitJsonSourceTraceIdResolver =
    createCircuitJsonSourceTraceIdResolver(
      connections,
      sourceConnectivityMap ??
        getConnectivityMapFromSimpleRouteJson(
          sourceSrj === srj ? srj : { ...sourceSrj, connections },
        ),
    )
  const declaredPcbPortIds = getSrjDeclaredPcbPortIds({
    connections,
    obstacles,
  })

  // Process each connection to create a source_trace
  connections.forEach((connection) => {
    // Extract port IDs from the connection points
    const connectedPortIds = connection.pointsToConnect
      .map((point) => point.pcb_port_id)
      .filter((pointId): pointId is string => Boolean(pointId))
    const connectedPortIdSet = new Set(connectedPortIds)
    const getNonEndpointObstacleConnectivityIds = (
      matchingObstacles: Obstacle[],
    ) =>
      getObstacleConnectivityIds(matchingObstacles).filter(
        (id) => !connectedPortIdSet.has(id),
      )
    const connectedPointIds = connection.pointsToConnect
      .map((point) => point.pointId)
      .filter((pointId): pointId is string => Boolean(pointId))

    // Look for original connection name (might be MST-suffixed by NetToPointPairsSolver)
    const netConnectionName =
      resolveCircuitJsonSourceTraceId(
        circuitJsonSourceTraceIdResolver,
        connection.name,
      ) ?? getCircuitJsonSourceTraceId(connection)

    const connectionReferences = new Set<string>(
      getSrjDeclaredConnectionReferences(connection),
    )

    // Physical terminals fix the net; unbound routes can attach by geometry.
    const obstaclesContainingEndpoints: Obstacle[] = []
    const hdRoute = hdRouteByConnectionName.get(connection.name)
    if (hdRoute) {
      const endpoints = getRouteEndpoints(hdRoute, srj)

      for (const endpoint of endpoints) {
        const containingObstacles = getObstacleIndex()
          .search({
            minX: endpoint.x,
            minY: endpoint.y,
            maxX: endpoint.x,
            maxY: endpoint.y,
          })
          .sort((a, b) => a.originalIndex - b.originalIndex)
        for (const { obstacle } of containingObstacles) {
          if (
            endpoint.layers.some((layer) => obstacle.layers.includes(layer)) &&
            pointToBoxDistance(endpoint, obstacle) <= 0 &&
            (connectedPortIds.length === 0 ||
              obstacle.netIsAssignable ||
              obstacle.connectedTo.some((id) => connectionReferences.has(id)))
          ) {
            obstaclesContainingEndpoints.push(obstacle)
          }
        }
      }
    }

    // Check if this source_trace already exists
    const existingSourceTrace = sourceTraceById.get(netConnectionName)

    if (existingSourceTrace) {
      // Add these port IDs to the existing source_trace
      const sourceTrace = existingSourceTrace as any
      sourceTrace.connected_source_port_ids = [
        ...new Set([
          ...sourceTrace.connected_source_port_ids,
          ...connectedPortIds,
        ]),
      ]
      sourceTrace.connected_source_net_ids = [
        ...new Set([
          ...(sourceTrace.connected_source_net_ids ?? []),
          ...connectedPointIds,
          ...getNonEndpointObstacleConnectivityIds(
            obstaclesContainingEndpoints,
          ),
        ]),
      ]
    } else {
      // Create a new source_trace for this connection
      const sourceTrace: AnyCircuitElement = {
        type: "source_trace",
        source_trace_id: netConnectionName,
        connected_source_port_ids: connectedPortIds,
        connected_source_net_ids: getNonEndpointObstacleConnectivityIds(
          obstaclesContainingEndpoints,
        ).concat(connectedPointIds),
      }
      sourceTraces.push(sourceTrace)
      sourceTraceById.set(netConnectionName, sourceTrace)
    }
  })

  if (hdRoutes.length > 0) {
    const connectionByName = new Map(
      connections.map((connection) => [connection.name, connection]),
    )
    const routeConnections = hdRoutes.map((route) => {
      if ("connection_name" in route) return route
      const connectsTo: string[] = []
      const connMap = circuitJsonSourceTraceIdResolver.connMap
      if (
        route.rootConnectionName &&
        !connMap.getNetConnectedToId(route.connectionName)
      ) {
        connectsTo.push(route.rootConnectionName)
      }
      return { connection_name: route.connectionName, connectsTo }
    })
    for (const trace of routeConnections) {
      const declaredSourceTraceId = resolveCircuitJsonSourceTraceId(
        circuitJsonSourceTraceIdResolver,
        trace.connection_name,
      )
      const connectedSourcePortIdSet = new Set(
        (trace.connectsTo ?? []).filter((id) => declaredPcbPortIds.has(id)),
      )
      // Completed routing phases can omit their nets from the active requests.
      // Their pad ownership still exists in the SRJ connectivity map.
      if (declaredSourceTraceId === undefined) {
        const connMap = circuitJsonSourceTraceIdResolver.connMap
        let traceNetId =
          connMap.getNetConnectedToId(trace.connection_name) ??
          (connMap.netMap[trace.connection_name]
            ? trace.connection_name
            : undefined)
        if (!traceNetId) {
          for (const reference of trace.connectsTo ?? []) {
            traceNetId =
              connMap.getNetConnectedToId(reference) ??
              (connMap.netMap[reference] ? reference : undefined)
            if (traceNetId) break
          }
        }
        if (traceNetId) {
          for (const reference of connMap.netMap[traceNetId]!) {
            if (declaredPcbPortIds.has(reference)) {
              connectedSourcePortIdSet.add(reference)
            }
          }
        }
      }
      const connectedSourcePortIds = [...connectedSourcePortIdSet]
      const connectedSourceNetIds = [
        ...new Set(
          (trace.connectsTo ?? []).filter(
            (id) => !connectedSourcePortIdSet.has(id),
          ),
        ),
      ]
      if (
        connectedSourcePortIds.length === 0 &&
        connectedSourceNetIds.length === 0
      )
        continue

      const connection = connectionByName.get(trace.connection_name)
      const sourceTraceId =
        declaredSourceTraceId ??
        trace.connectsTo
          ?.map((connectionId) =>
            resolveCircuitJsonSourceTraceId(
              circuitJsonSourceTraceIdResolver,
              connectionId,
            ),
          )
          .find((connectionName) => connectionName !== undefined) ??
        (connection
          ? getCircuitJsonSourceTraceId(connection)
          : (trace.connection_name as CircuitJsonSourceTraceId))
      const existingSourceTrace = sourceTraceById.get(sourceTraceId)
      if (existingSourceTrace?.type === "source_trace") {
        existingSourceTrace.connected_source_port_ids = [
          ...new Set([
            ...existingSourceTrace.connected_source_port_ids,
            ...connectedSourcePortIds,
          ]),
        ]
        existingSourceTrace.connected_source_net_ids = [
          ...new Set([
            ...(existingSourceTrace.connected_source_net_ids ?? []),
            ...connectedSourceNetIds,
          ]),
        ]
        continue
      }
      const sourceTrace: AnyCircuitElement = {
        type: "source_trace",
        source_trace_id: sourceTraceId,
        connected_source_port_ids: connectedSourcePortIds,
        connected_source_net_ids: connectedSourceNetIds,
      }
      sourceTraces.push(sourceTrace)
      sourceTraceById.set(sourceTraceId, sourceTrace)
    }
  }

  return sourceTraces
}

/**
 * Create circuit-json pcb_port elements for the connection points
 */
function createPcbPorts(srj: SimpleRouteJson): AnyCircuitElement[] {
  const portMap = new Map<string, any>()

  srj.connections.forEach((connection) => {
    connection.pointsToConnect.forEach((point) => {
      if (point.pcb_port_id) {
        portMap.set(point.pcb_port_id, {
          type: "pcb_port",
          pcb_port_id: point.pcb_port_id,
          source_port_id: point.pcb_port_id, // Assuming same ID for simplicity
          x: point.x,
          y: point.y,
          layers: getConnectionPointLayers(point),
        })
      }
    })
  })

  return Array.from(portMap.values())
}

function getPcbPortPositionMap(srj: SimpleRouteJson) {
  const portPositionMap = new Map<string, { x: number; y: number }>()

  for (const connection of srj.connections) {
    for (const point of connection.pointsToConnect) {
      if (!point.pcb_port_id) continue
      portPositionMap.set(point.pcb_port_id, { x: point.x, y: point.y })
    }
  }

  return portPositionMap
}

function getBestObstaclePcbPortId(
  obstacleCenter: Obstacle["center"],
  candidatePortIds: string[],
  portPositionMap: Map<string, { x: number; y: number }>,
): string | undefined {
  let bestPcbPortId: string | undefined
  let bestDistance = Number.POSITIVE_INFINITY

  for (const pcbPortId of candidatePortIds) {
    const position = portPositionMap.get(pcbPortId)
    if (!position) continue

    const distance = Math.hypot(
      position.x - obstacleCenter.x,
      position.y - obstacleCenter.y,
    )

    if (distance < bestDistance) {
      bestDistance = distance
      bestPcbPortId = pcbPortId
    }
  }

  return bestPcbPortId ?? candidatePortIds[0]
}

const layerNames = new Set<string>([
  "top",
  "bottom",
  "inner1",
  "inner2",
  "inner3",
  "inner4",
  "inner5",
  "inner6",
  "inner7",
  "inner8",
])

const isLayerName = (layer: string): layer is LayerName => layerNames.has(layer)

/**
 * Create pad-like circuit-json elements from SRJ obstacles.
 * Multi-layer obstacles represent plated holes and must not be deduped away
 * against top-side SMT pads that share the same connectivity metadata.
 */
/** Keep distinct pieces of one physical pad while deduplicating identical obstacles. */
function getPadFragmentId(
  baseId: string,
  obstacle: Obstacle,
  obstacleIndex: number,
  geometriesById: Map<string, Set<string>>,
): string | undefined {
  const geometryKey = JSON.stringify([
    obstacle.center.x,
    obstacle.center.y,
    obstacle.width,
    obstacle.height,
    obstacle.ccwRotationDegrees ?? 0,
    [...obstacle.layers].sort(),
  ])
  const geometries = geometriesById.get(baseId) ?? new Set<string>()
  if (geometries.has(geometryKey)) return undefined
  const id =
    geometries.size === 0 ? baseId : `${baseId}_fragment_${obstacleIndex}`
  geometries.add(geometryKey)
  geometriesById.set(baseId, geometries)
  return id
}

export function createPcbPadElements(
  srj: SimpleRouteJson,
  representedPadObstacleIndexes?: Set<number>,
): AnyCircuitElement[] {
  const pads: AnyCircuitElement[] = []
  const addedSmtPadIds = new Map<string, Set<string>>()
  const addedPlatedHoleIds = new Map<string, Set<string>>()
  const portPositionMap = getPcbPortPositionMap(srj)
  const declaredPcbPortIds = getSrjDeclaredPcbPortIds(srj)
  let connectionPointsByCell: Map<string, IndexedConnectionPoint[]> | undefined
  let connectionReferenceSets: Set<string>[] | undefined
  const getLegacyCandidatePortIds = (
    obstacle: Obstacle,
    connectedTo: string[],
  ): string[] => {
    if (!connectionPointsByCell) {
      connectionPointsByCell = new Map()
      for (const [connectionIndex, connection] of srj.connections.entries()) {
        for (const [
          pointIndex,
          point,
        ] of connection.pointsToConnect.entries()) {
          if (!point.pcb_port_id) continue
          const cellKey = getConnectionPointCellKey(point.x, point.y)
          const entry: IndexedConnectionPoint = {
            connectionIndex,
            pointIndex,
            pcbPortId: point.pcb_port_id,
            x: point.x,
            y: point.y,
          }
          const cell = connectionPointsByCell.get(cellKey)
          if (cell) cell.push(entry)
          else connectionPointsByCell.set(cellKey, [entry])
        }
      }
    }
    if (!connectionReferenceSets) {
      connectionReferenceSets = srj.connections.map(
        (connection) => new Set(getSrjDeclaredConnectionReferences(connection)),
      )
    }
    const centerCellX = Math.floor(
      obstacle.center.x / CONNECTION_POINT_TOLERANCE,
    )
    const centerCellY = Math.floor(
      obstacle.center.y / CONNECTION_POINT_TOLERANCE,
    )
    const nearbyPoints: IndexedConnectionPoint[] = []
    for (let offsetX = -1; offsetX <= 1; offsetX++) {
      for (let offsetY = -1; offsetY <= 1; offsetY++) {
        const cell = connectionPointsByCell.get(
          `${centerCellX + offsetX},${centerCellY + offsetY}`,
        )
        if (!cell) continue
        for (const entry of cell) {
          if (
            Math.hypot(
              entry.x - obstacle.center.x,
              entry.y - obstacle.center.y,
            ) < CONNECTION_POINT_TOLERANCE
          ) {
            nearbyPoints.push(entry)
          }
        }
      }
    }
    nearbyPoints.sort(
      (a, b) =>
        a.connectionIndex - b.connectionIndex || a.pointIndex - b.pointIndex,
    )
    const connectedToSet = new Set(connectedTo)
    const candidatePortIds: string[] = []
    for (const entry of nearbyPoints) {
      if (!obstacle.netIsAssignable) {
        const connectionReferences =
          connectionReferenceSets[entry.connectionIndex]!
        let matchesConnection = false
        for (const reference of connectionReferences) {
          if (connectedToSet.has(reference)) {
            matchesConnection = true
            break
          }
        }
        if (!matchesConnection) continue
      }
      candidatePortIds.push(entry.pcbPortId)
    }
    return candidatePortIds
  }

  for (const [obstacleIndex, obstacle] of srj.obstacles.entries()) {
    if (obstacle.isNonPlatedHole) {
      const common = {
        type: "pcb_hole" as const,
        pcb_hole_id: obstacle.obstacleId ?? `pcb_hole_${obstacleIndex}`,
        x: obstacle.center.x,
        y: obstacle.center.y,
      }
      if (obstacle.shape === "circle") {
        pads.push({
          ...common,
          hole_shape: "circle",
          hole_diameter: obstacle.width,
        })
      } else {
        const rotation = obstacle.ccwRotationDegrees ?? 0
        if (rotation % 90 !== 0) {
          throw new Error(
            `Cannot represent rotated rectangular hole ${common.pcb_hole_id} in Circuit JSON`,
          )
        }
        const swapDimensions = rotation % 180 !== 0
        pads.push({
          ...common,
          hole_shape: "rect",
          hole_width: swapDimensions ? obstacle.height : obstacle.width,
          hole_height: swapDimensions ? obstacle.width : obstacle.height,
        })
      }
      continue
    }
    const connectedTo = obstacle.connectedTo
    const circuitJsonMetadata = getCircuitJsonMetadata(obstacle)
    if (obstacle.isCopperPour) continue
    // A fixed via centered on a terminal is its existing plated connection,
    // including when its surface layer was absorbed into the SMT-pad obstacle.
    // Keep that bridge in continuity checks instead of requiring a new via.
    if (
      circuitJsonMetadata.pcb_via_id &&
      !connectedTo.some((pcbPortId) => {
        const terminal = portPositionMap.get(pcbPortId)
        return (
          terminal?.x === obstacle.center.x && terminal.y === obstacle.center.y
        )
      })
    ) {
      continue
    }

    // An imported pad can belong to a net outside the current routing task.
    // Its source identity still describes copper that DRC must retain.
    const sourceComponentName = circuitJsonMetadata.source_component_name
    const sourcePortName = circuitJsonMetadata.source_port_name
    const sourcePadId =
      sourceComponentName && sourcePortName
        ? (obstacle.obstacleId ?? `${sourceComponentName}.${sourcePortName}`)
        : undefined
    const smtPadId = circuitJsonMetadata.pcb_smtpad_id ?? sourcePadId
    const platedHoleId =
      circuitJsonMetadata.pcb_plated_hole_id ?? circuitJsonMetadata.pcb_via_id
    const candidatePortIds = [
      ...new Set([
        ...(circuitJsonMetadata.pcb_port_id
          ? [circuitJsonMetadata.pcb_port_id]
          : []),
        ...connectedTo.filter((id) => declaredPcbPortIds.has(id)),
      ]),
    ]
    // Legacy SRJs may identify pad ownership only by the connection name.
    // Require both electrical ownership and the terminal's physical center.
    if (candidatePortIds.length === 0) {
      candidatePortIds.push(...getLegacyCandidatePortIds(obstacle, connectedTo))
    }
    // Imported metadata may use an older port alias. Prefer it only when
    // that port is present in the SRJ's exported connection points.
    const pcbPortId =
      circuitJsonMetadata.pcb_port_id &&
      portPositionMap.has(circuitJsonMetadata.pcb_port_id)
        ? circuitJsonMetadata.pcb_port_id
        : getBestObstaclePcbPortId(
            obstacle.center,
            candidatePortIds,
            portPositionMap,
          )

    if (!smtPadId && !platedHoleId && !pcbPortId) continue

    const layers = obstacle.layers.filter(isLayerName)
    if (layers.length === 0) continue

    // Identical pad fragments are already represented by the first element.
    representedPadObstacleIndexes?.add(obstacleIndex)

    const width = obstacle.width
    const height = obstacle.height
    const x = obstacle.center.x
    const y = obstacle.center.y
    const rotationDegrees = obstacle.ccwRotationDegrees

    const isMultiLayerObstacle = Boolean(platedHoleId) || layers.length > 1

    if (isMultiLayerObstacle) {
      const id = getPadFragmentId(
        platedHoleId ?? `pcb_plated_hole_${x.toFixed(3)}_${y.toFixed(3)}`,
        obstacle,
        obstacleIndex,
        addedPlatedHoleIds,
      )
      if (id === undefined) continue

      if (
        typeof rotationDegrees === "number" &&
        Number.isFinite(rotationDegrees)
      ) {
        const holeDiameter = Math.max(Math.min(width, height) * 0.5, 0.1)
        pads.push({
          type: "pcb_plated_hole",
          pcb_plated_hole_id: id,
          shape: "rotated_pill_hole_with_rect_pad",
          hole_shape: "rotated_pill",
          pad_shape: "rect",
          hole_width: holeDiameter,
          hole_height: holeDiameter,
          hole_ccw_rotation: rotationDegrees,
          rect_pad_width: width,
          rect_pad_height: height,
          rect_ccw_rotation: rotationDegrees,
          hole_offset_x: 0,
          hole_offset_y: 0,
          x,
          y,
          layers,
          ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
        })
        continue
      }

      const isCircularLike = Math.abs(width - height) < 0.001

      if (isCircularLike) {
        pads.push({
          type: "pcb_plated_hole",
          pcb_plated_hole_id: id,
          shape: "circle",
          outer_diameter: Math.max(width, height),
          hole_diameter: circuitJsonMetadata.pcb_via_id
            ? getViaDimensions(srj).holeDiameter
            : Math.max(Math.min(width, height) * 0.5, 0.1),
          x,
          y,
          layers,
          ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
        })
        continue
      }

      pads.push({
        type: "pcb_plated_hole",
        pcb_plated_hole_id: id,
        shape: "circular_hole_with_rect_pad",
        hole_shape: "circle",
        hole_diameter: Math.max(Math.min(width, height) * 0.5, 0.1),
        rect_pad_width: width,
        rect_pad_height: height,
        hole_offset_x: 0,
        hole_offset_y: 0,
        x,
        y,
        layers,
        ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
      } as any)
      continue
    }

    const id = getPadFragmentId(
      smtPadId ?? `pcb_smtpad_${x.toFixed(3)}_${y.toFixed(3)}`,
      obstacle,
      obstacleIndex,
      addedSmtPadIds,
    )
    if (id === undefined) continue

    // Imported SRJ can contain oval pads beyond the router's rectangle type.
    if (
      obstacle.shape === "circle" ||
      (String(obstacle.type) === "oval" && width === height)
    ) {
      pads.push({
        type: "pcb_smtpad",
        pcb_smtpad_id: id,
        layer: layers[0],
        shape: "circle",
        radius: width / 2,
        x,
        y,
        ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
      })
      continue
    }

    if (
      typeof rotationDegrees === "number" &&
      Number.isFinite(rotationDegrees)
    ) {
      pads.push({
        type: "pcb_smtpad",
        pcb_smtpad_id: id,
        layer: layers[0],
        shape: "rotated_rect",
        x,
        y,
        width,
        height,
        ccw_rotation: rotationDegrees,
        ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
      })
      continue
    }

    pads.push({
      type: "pcb_smtpad",
      pcb_smtpad_id: id,
      layer: layers[0],
      shape: "rect",
      width,
      height,
      x,
      y,
      ...(pcbPortId ? { pcb_port_id: pcbPortId } : {}),
    } as any)
  }

  return pads
}

/**
 * Extract vias from routes and convert them to pcb_via objects
 * @param routes The routes to extract vias from
 * @param minViaDiameter Default diameter for vias
 * @returns An array of PcbVia elements
 */
function getViaDrillLayers(
  via: { from_layer: string; to_layer: string; layers?: string[] },
  layerCount: number,
  allowBlindAndBuriedVias: boolean,
): LayerName[] {
  if (allowBlindAndBuriedVias && via.layers !== undefined) {
    return via.layers as LayerName[]
  }
  const drillSpan = allowBlindAndBuriedVias
    ? via
    : {
        from_layer: "top",
        to_layer: mapZToLayerName(layerCount - 1, layerCount),
      }
  return getViaLayers(drillSpan, layerCount) as LayerName[]
}

function extractViasFromRoutes(
  routes: SimplifiedPcbTrace[] | HighDensityRoute[],
  layerCount: number,
  minViaDiameter = 0.3,
  minViaHoleDiameter = minViaDiameter * 0.5,
  allowBlindAndBuriedVias = false,
): PcbVia[] {
  const vias: PcbVia[] = []
  const viaLocations = new Set<string>() // Track unique via locations

  if (routes.length > 0) {
    if ("type" in routes[0] && routes[0].type === "pcb_trace") {
      // Extract vias from SimplifiedPcbTraces
      ;(routes as SimplifiedPcbTrace[]).forEach((trace) => {
        trace.route.forEach((segment) => {
          if (segment.route_type === "via") {
            if (
              !isLayerName(segment.from_layer) ||
              !isLayerName(segment.to_layer)
            ) {
              return
            }
            const viaDiameter = segment.via_diameter ?? minViaDiameter
            const viaHoleDiameter =
              segment.via_hole_diameter ?? minViaHoleDiameter
            const locationKey = `${segment.x},${segment.y},${segment.from_layer},${segment.to_layer}`
            if (!viaLocations.has(locationKey)) {
              vias.push({
                type: "pcb_via",
                pcb_via_id: `via_${vias.length}`,
                pcb_trace_id: trace.pcb_trace_id,
                x: segment.x,
                y: segment.y,
                outer_diameter: viaDiameter,
                hole_diameter: viaHoleDiameter,
                layers: getViaDrillLayers(
                  segment,
                  layerCount,
                  allowBlindAndBuriedVias,
                ),
              })
              viaLocations.add(locationKey)
            }
          }
        })
      })
    } else {
      // Extract vias from HighDensityRoutes by looking for layer changes
      ;(routes as HighDensityRoute[]).forEach((route, routeIndex) => {
        const traceId = `trace_${routeIndex}`
        const viaDiameter = route.viaDiameter ?? minViaDiameter
        const viaHoleDiameter = minViaHoleDiameter
        for (let i = 1; i < route.route.length; i++) {
          const prevPoint = route.route[i - 1]
          const currPoint = route.route[i]

          // If z-coordinate changes, we have a via
          if (
            prevPoint.z !== currPoint.z &&
            Math.abs(prevPoint.x - currPoint.x) < 0.01 &&
            Math.abs(prevPoint.y - currPoint.y) < 0.01
          ) {
            const fromLayer = mapZToLayerName(prevPoint.z, layerCount)
            const toLayer = mapZToLayerName(currPoint.z, layerCount)
            const locationKey = `${currPoint.x},${currPoint.y},${fromLayer},${toLayer}`

            if (!viaLocations.has(locationKey)) {
              vias.push({
                type: "pcb_via",
                pcb_via_id: `via_${vias.length}`,
                pcb_trace_id: traceId,
                x: currPoint.x,
                y: currPoint.y,
                outer_diameter: viaDiameter,
                hole_diameter: viaHoleDiameter,
                layers: getViaDrillLayers(
                  { from_layer: fromLayer, to_layer: toLayer },
                  layerCount,
                  allowBlindAndBuriedVias,
                ),
              })
              viaLocations.add(locationKey)
            }
          }
        }
      })
    }
  }

  return vias
}

/**
 * Convert the autorouter output to circuit-json format
 * @param srjWithPointPairs The SimpleRouteJson created by the NetToPointPairsSolver
 * @param routes The SimplifiedPcbTraces or HighDensityRoutes to convert
 */
export type CircuitJsonConnectivityMaps = {
  source: ConnectivityMap
  route: ConnectivityMap
}

export type ConvertToCircuitJsonOptions = {
  minTraceWidth?: number
  minViaDiameter?: number
  minViaHoleDiameter?: number
  originalSrj?: SimpleRouteJson
  includeOriginalConnections?: boolean
  /** Reuse only while the source and point-pair SRJ connectivity is unchanged. */
  connectivityMaps?: CircuitJsonConnectivityMaps
  /** Collect obstacles represented by pads, including deduplicated fragments. */
  representedPadObstacleIndexes?: Set<number>
}

export function createPcbBoardElement(srj: SimpleRouteJson): PcbBoard {
  const { minX, maxX, minY, maxY } = srj.bounds

  return {
    type: "pcb_board",
    pcb_board_id: "__autorouting_board__",
    thickness: 1.6,
    num_layers: srj.layerCount,
    center: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
    width: maxX - minX,
    height: maxY - minY,
    ...(srj.outline
      ? { outline: srj.outline, shape: "polygon" as const }
      : { shape: "rect" as const }),
    material: "fr4",
    min_trace_to_hole_edge_clearance: srj.minTraceToHoleEdgeClearance,
    min_pad_edge_to_pad_edge_clearance: srj.minPadEdgeToPadEdgeClearance,
    ...(srj.minBoardEdgeClearance !== undefined
      ? { min_board_edge_clearance: srj.minBoardEdgeClearance }
      : {}),
  }
}

export function convertToCircuitJson(
  inputSrjWithPointPairs: SimpleRouteJson,
  routes: SimplifiedPcbTrace[] | HighDensityRoute[],
  options: ConvertToCircuitJsonOptions = {},
): AnyCircuitElement[] {
  const {
    minTraceWidth = 0.1,
    minViaDiameter,
    minViaHoleDiameter,
    originalSrj: inputOriginalSrj,
    includeOriginalConnections = false,
  } = options
  const srjWithPointPairs = getSrjWithImportedPadPortIds(inputSrjWithPointPairs)
  const originalSrj = inputOriginalSrj
    ? getSrjWithImportedPadPortIds(inputOriginalSrj)
    : undefined
  const viaDimensions = getViaDimensions(srjWithPointPairs)
  const resolvedMinViaDiameter = minViaDiameter ?? viaDimensions.padDiameter
  const requestedMinViaHoleDiameter =
    srjWithPointPairs.min_via_hole_diameter ??
    srjWithPointPairs.minViaHoleDiameter
  const resolvedMinViaHoleDiameter =
    minViaHoleDiameter ??
    requestedMinViaHoleDiameter ??
    (minViaDiameter !== undefined
      ? resolvedMinViaDiameter * 0.5
      : viaDimensions.holeDiameter)

  // Start with empty circuit JSON
  const circuitJson: AnyCircuitElement[] = []

  // Add source traces from connection information
  circuitJson.push(
    ...createSourceTraces(
      srjWithPointPairs,
      routes,
      includeOriginalConnections && originalSrj
        ? originalSrj
        : srjWithPointPairs,
      options.connectivityMaps?.source,
    ),
  )

  // Add PCB ports for connection points
  circuitJson.push(
    ...createPcbPorts(
      includeOriginalConnections && originalSrj
        ? originalSrj
        : srjWithPointPairs,
    ),
  )

  // Add PCB pads / plated holes represented by SRJ obstacles
  circuitJson.push(
    ...createPcbPadElements(
      originalSrj ?? srjWithPointPairs,
      options.representedPadObstacleIndexes,
    ),
  )

  // Extract and add vias as independent pcb_via elements
  circuitJson.push(
    ...extractViasFromRoutes(
      routes,
      srjWithPointPairs.layerCount,
      resolvedMinViaDiameter,
      resolvedMinViaHoleDiameter,
      (originalSrj ?? srjWithPointPairs).allowBlindAndBuriedVias === true,
    ),
  )

  const routeConnectionReferences = new Set<string>(
    srjWithPointPairs.connections.flatMap(getSrjDeclaredConnectionReferences),
  )
  const routeCircuitJsonSourceTraceIdResolver =
    createCircuitJsonSourceTraceIdResolver(
      includeOriginalConnections && originalSrj
        ? [
            ...srjWithPointPairs.connections,
            ...originalSrj.connections.filter(
              (connection) => !routeConnectionReferences.has(connection.name),
            ),
          ]
        : srjWithPointPairs.connections,
      options.connectivityMaps?.route ??
        getConnectivityMapFromSimpleRouteJson(srjWithPointPairs),
    )

  // Process routes based on their type
  if (routes.length > 0) {
    if ("type" in routes[0] && routes[0].type === "pcb_trace") {
      // Handle SimplifiedPcbTraces
      ;(routes as SimplifiedPcbTrace[]).forEach((trace) => {
        const connectionName =
          resolveCircuitJsonSourceTraceId(
            routeCircuitJsonSourceTraceIdResolver,
            trace.connection_name,
          ) ??
          trace.connectsTo
            ?.map((connectionId) =>
              resolveCircuitJsonSourceTraceId(
                routeCircuitJsonSourceTraceIdResolver,
                connectionId,
              ),
            )
            .find((mappedConnectionName) => Boolean(mappedConnectionName)) ??
          (trace.connection_name as CircuitJsonSourceTraceId)
        circuitJson.push(
          convertSimplifiedPcbTraceToCircuitJson(
            trace,
            connectionName,
          ) as AnyCircuitElement,
        )
      })
    } else {
      // Handle HighDensityRoutes - may produce multiple traces per route if jumpers exist
      ;(routes as HighDensityRoute[]).forEach((route, index) => {
        let connectionName = resolveCircuitJsonSourceTraceId(
          routeCircuitJsonSourceTraceIdResolver,
          route.connectionName,
        )
        if (
          !connectionName &&
          !routeCircuitJsonSourceTraceIdResolver.connMap.getNetConnectedToId(
            route.connectionName,
          ) &&
          route.rootConnectionName
        ) {
          connectionName = resolveCircuitJsonSourceTraceId(
            routeCircuitJsonSourceTraceIdResolver,
            route.rootConnectionName,
          )
        }
        connectionName ??= route.connectionName as CircuitJsonSourceTraceId
        const traces = convertHdRouteToCircuitJsonTraces(
          route,
          `trace_${index}`,
          connectionName,
          srjWithPointPairs.layerCount,
          minTraceWidth,
        )
        circuitJson.push(...(traces as AnyCircuitElement[]))
      })
    }
  }

  return circuitJson
}
