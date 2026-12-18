import type { PreloadedTracePortAssignment } from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"
import { getConnectionPointLayers } from "lib/types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import type {
  ConnectionHgWithSimpleRouteConnection,
  HgPortPointPathingSolverParams,
} from "../hgportpointpathingsolver/types"

export const VIA_GEOMETRY_TOLERANCE_MM = 1e-9

/**
 * Moderate saddle cells (>= ~0.38x viaDiameter) are routinely solved in-place
 * via GrowShrink / negative BOUNDARY_PADDING. Trigger the split-graph guard
 * when a non-cramped transition lands inside a sub-drill-core cell
 * (<= 0.36x minViaPadDiameter, e.g. 0.12mm LCD breakout cells vs 0.45mm via).
 */
export const SUB_VIA_CORE_TRIGGER_RATIO = 0.36

export type SubViaSplitGraphInput = Omit<
  HgPortPointPathingSolverParams,
  "connections"
> & {
  connections: ConnectionHgWithSimpleRouteConnection[]
}

export const getSplitSerializedRegionId = (
  regionId: string,
  z: number,
): string => `${regionId}::z${z}`

const getRegionIdsWithPreloadedLayerChanges = (
  ports: HgPortPointPathingSolverParams["graph"]["ports"],
): Set<string> => {
  const regionIdsWithLayerChanges = new Set<string>()
  const entriesByTraceId = new Map<
    string,
    Array<{
      port: HgPortPointPathingSolverParams["graph"]["ports"][number]
      assignment: PreloadedTracePortAssignment
    }>
  >()

  for (const port of ports) {
    for (const assignment of port.d._preloadedTracePortAssignments ?? []) {
      let list = entriesByTraceId.get(assignment.traceId)
      if (!list) {
        list = []
        entriesByTraceId.set(assignment.traceId, list)
      }
      list.push({ port, assignment })
    }
  }

  for (const entries of entriesByTraceId.values()) {
    entries.sort(
      (left, right) =>
        left.assignment.routePosition - right.assignment.routePosition ||
        left.assignment.z - right.assignment.z ||
        left.port.d.portId.localeCompare(right.port.d.portId),
    )
    const deduped = entries.filter(
      (item, index) =>
        index === 0 || item.port.d.portId !== entries[index - 1]!.port.d.portId,
    )
    for (let index = 0; index < deduped.length - 1; index++) {
      const from = deduped[index]!
      const to = deduped[index + 1]!
      if (from.assignment.z === to.assignment.z) continue
      const toRegionIds = new Set([
        to.port.region1.regionId,
        to.port.region2.regionId,
      ])
      for (const regionId of [
        from.port.region1.regionId,
        from.port.region2.regionId,
      ]) {
        if (toRegionIds.has(regionId)) {
          regionIdsWithLayerChanges.add(regionId)
        }
      }
    }
  }

  return regionIdsWithLayerChanges
}

const getSharedEndpointZLayers = (params: {
  connection: ConnectionHgWithSimpleRouteConnection
  endpointIndex: 0 | 1
  regionAvailableZ: number[]
  layerCount: number
}): number[] => {
  const point =
    params.connection.simpleRouteConnection?.pointsToConnect[
      params.endpointIndex
    ]
  if (!point) return []
  const pointZLayers = getConnectionPointLayers(point).map((layerName) =>
    mapLayerNameToZ(layerName, params.layerCount),
  )
  return params.regionAvailableZ.filter((z) => pointZLayers.includes(z))
}

/**
 * Returns multi-layer regions physically narrower than `minViaPadDiameter`
 * that can safely be split into per-layer hypergraph regions so routes cannot
 * transition layers inside them.
 */
export const getSplittableSubViaRegionIds = (
  params: SubViaSplitGraphInput,
): Set<string> => {
  const minViaPadDiameter = params.minViaPadDiameter
  if (
    typeof minViaPadDiameter !== "number" ||
    !Number.isFinite(minViaPadDiameter) ||
    minViaPadDiameter <= 0
  ) {
    return new Set()
  }

  const regionsWithPreloadedLayerChanges =
    getRegionIdsWithPreloadedLayerChanges(params.graph.ports)
  const regionsWithMultiLayerEndpoints = new Set<string>()
  for (const connection of params.connections) {
    if (
      getSharedEndpointZLayers({
        connection,
        endpointIndex: 0,
        regionAvailableZ: connection.startRegion.d.availableZ,
        layerCount: params.layerCount,
      }).length >= 2
    ) {
      regionsWithMultiLayerEndpoints.add(connection.startRegion.regionId)
    }
    if (
      getSharedEndpointZLayers({
        connection,
        endpointIndex: 1,
        regionAvailableZ: connection.endRegion.d.availableZ,
        layerCount: params.layerCount,
      }).length >= 2
    ) {
      regionsWithMultiLayerEndpoints.add(connection.endRegion.regionId)
    }
  }

  const splittableIds = new Set<string>()
  for (const region of params.graph.regions) {
    const isAssignableVia = Boolean(
      (region.d as { _assignableVia?: boolean })._assignableVia,
    )
    if (
      isAssignableVia ||
      region.d.availableZ.length < 2 ||
      regionsWithPreloadedLayerChanges.has(region.regionId) ||
      regionsWithMultiLayerEndpoints.has(region.regionId) ||
      Math.min(region.d.width, region.d.height) + VIA_GEOMETRY_TOLERANCE_MM >=
        minViaPadDiameter
    ) {
      continue
    }
    splittableIds.add(region.regionId)
  }
  return splittableIds
}
