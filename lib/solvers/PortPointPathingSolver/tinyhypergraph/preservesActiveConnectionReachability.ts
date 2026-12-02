import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import { hasPreloadedTraceSectionMetadata } from "./serializePreloadedTraceAssignments"

type SerializedRegion = SerializedHyperGraph["regions"][number]
type SerializedPort = SerializedHyperGraph["ports"][number]
type SerializedConnection = NonNullable<
  SerializedHyperGraph["connections"]
>[number]

type RegionReachabilityData = {
  netId?: number
  NetId?: number
  _containsObstacle?: boolean
  _tinyTerminalNetId?: string
}

type PortReachabilityData = {
  _preloadedCopperNetIds?: string[]
}

type ConnectionTraversalContext = {
  connection: SerializedConnection
  routeNetIndex: number | undefined
  endpointRegionIds: ReadonlySet<string>
  regionById: ReadonlyMap<string, SerializedRegion>
  incidentPortsByRegionId: ReadonlyMap<string, readonly SerializedPort[]>
}

const asRegionReachabilityData = (
  metadata: unknown,
): RegionReachabilityData => {
  if (typeof metadata === "object" && metadata !== null) {
    return metadata as RegionReachabilityData
  }
  return {}
}

const asPortReachabilityData = (metadata: unknown): PortReachabilityData => {
  if (typeof metadata === "object" && metadata !== null) {
    return metadata as PortReachabilityData
  }
  return {}
}

const getExplicitRegionNetId = (
  data: RegionReachabilityData,
): number | undefined => {
  if (typeof data.netId === "number" && Number.isFinite(data.netId)) {
    return data.netId
  }
  if (typeof data.NetId === "number" && Number.isFinite(data.NetId)) {
    return data.NetId
  }
  return undefined
}

const recordTerminalNetIndex = (
  region: SerializedRegion,
  netIndexByNetId: Map<string, number>,
): void => {
  const data = asRegionReachabilityData(region.d)
  if (typeof data._tinyTerminalNetId !== "string") return
  const explicitNetId = getExplicitRegionNetId(data)
  if (explicitNetId === undefined || explicitNetId < 0) return
  netIndexByNetId.set(data._tinyTerminalNetId, explicitNetId)
}

const buildRouteNetIndexByNetId = (
  regions: readonly SerializedRegion[],
): Map<string, number> => {
  const netIndexByNetId = new Map<string, number>()
  for (const region of regions) {
    recordTerminalNetIndex(region, netIndexByNetId)
  }
  return netIndexByNetId
}

const buildIncidentPortsByRegionId = (
  ports: readonly SerializedPort[],
): Map<string, SerializedPort[]> => {
  const incidentByRegionId = new Map<string, SerializedPort[]>()
  for (const port of ports) {
    for (const regionId of [port.region1Id, port.region2Id]) {
      const list = incidentByRegionId.get(regionId) ?? []
      list.push(port)
      incidentByRegionId.set(regionId, list)
    }
  }
  return incidentByRegionId
}

const isPortTraversableByNet = (
  port: SerializedPort,
  netId: string | undefined,
): boolean => {
  const reservedNets = asPortReachabilityData(port.d)._preloadedCopperNetIds
  if (!reservedNets || reservedNets.length === 0) {
    return true
  }
  if (!netId || reservedNets.length !== 1) return false
  return reservedNets[0] === netId
}

const isConnectionEndpoint = (
  regionId: string,
  connection: SerializedConnection,
): boolean => {
  if (regionId === connection.startRegionId) return true
  return regionId === connection.endRegionId
}

const isUnownedNonEndpointObstacle = (
  regionId: string,
  context: {
    data: RegionReachabilityData
    endpointRegionIds: ReadonlySet<string>
  },
): boolean => {
  if (context.data._containsObstacle !== true) return false
  return !context.endpointRegionIds.has(regionId)
}

const isRegionTraversableByConnection = (
  regionId: string,
  context: ConnectionTraversalContext,
): boolean => {
  if (isConnectionEndpoint(regionId, context.connection)) return true
  const region = context.regionById.get(regionId)
  if (!region) return false

  const data = asRegionReachabilityData(region.d)
  const explicitNetId = getExplicitRegionNetId(data)
  if (explicitNetId === undefined || explicitNetId === -1) {
    return !isUnownedNonEndpointObstacle(regionId, {
      data,
      endpointRegionIds: context.endpointRegionIds,
    })
  }
  return explicitNetId === context.routeNetIndex
}

const resolveNextTraversableRegionId = (
  port: SerializedPort,
  step: {
    currentId: string
    visited: ReadonlySet<string>
    context: ConnectionTraversalContext
  },
): string | undefined => {
  const netId = step.context.connection.mutuallyConnectedNetworkId
  if (!isPortTraversableByNet(port, netId)) return undefined
  const nextId =
    port.region1Id === step.currentId ? port.region2Id : port.region1Id
  if (step.visited.has(nextId)) return undefined
  if (!isRegionTraversableByConnection(nextId, step.context)) return undefined
  return nextId
}

const searchConnectionPath = (context: ConnectionTraversalContext): boolean => {
  const { startRegionId, endRegionId } = context.connection
  const visited = new Set<string>([startRegionId])
  const queue = [startRegionId]

  for (let head = 0; head < queue.length; head++) {
    const currentId = queue[head]!
    for (const port of context.incidentPortsByRegionId.get(currentId) ?? []) {
      const nextId = resolveNextTraversableRegionId(port, {
        currentId,
        visited,
        context,
      })
      if (!nextId) continue
      if (nextId === endRegionId) return true
      visited.add(nextId)
      queue.push(nextId)
    }
  }
  return false
}

const canConnectionReachTarget = (
  context: ConnectionTraversalContext,
): boolean => {
  const { startRegionId, endRegionId } = context.connection
  if (!context.regionById.has(startRegionId)) return false
  if (!context.regionById.has(endRegionId)) return false
  if (startRegionId === endRegionId) return true
  return searchConnectionPath(context)
}

/**
 * Verifies statically that every active non-preloaded connection retains a
 * legal path between its endpoint regions after candidate per-layer splitting,
 * preventing topological disconnection without relying on solver fallbacks.
 */
export const preservesActiveConnectionReachability = (
  serializedHyperGraph: SerializedHyperGraph,
): boolean => {
  const connections = serializedHyperGraph.connections ?? []
  const endpointRegionIds = new Set<string>()
  for (const connection of connections) {
    endpointRegionIds.add(connection.startRegionId)
    endpointRegionIds.add(connection.endRegionId)
  }

  const regionById = new Map(
    serializedHyperGraph.regions.map((region) => [region.regionId, region]),
  )
  const incidentPortsByRegionId = buildIncidentPortsByRegionId(
    serializedHyperGraph.ports,
  )
  const routeNetIndexByNetId = buildRouteNetIndexByNetId(
    serializedHyperGraph.regions,
  )

  for (const connection of connections) {
    if (hasPreloadedTraceSectionMetadata(connection)) continue
    const netKey =
      connection.mutuallyConnectedNetworkId ?? connection.connectionId
    const reachable = canConnectionReachTarget({
      connection,
      routeNetIndex: routeNetIndexByNetId.get(netKey),
      endpointRegionIds,
      regionById,
      incidentPortsByRegionId,
    })
    if (!reachable) {
      return false
    }
  }

  return true
}
