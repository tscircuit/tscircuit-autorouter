import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { PortPointPlanSeed } from "./PortPointPlanSeed"
import type { SeededRouteAssignment } from "./SeededRouteAssignment"
import { getSeededRouteAssignments } from "./getSeededRouteAssignments"

type SerializedRegion = SerializedHyperGraph["regions"][number]
type SerializedPort = SerializedHyperGraph["ports"][number]

/**
 * Seed a graph with the routes of an earlier plan of the same board.
 *
 * A route keeps its earlier way only when the new graph still allows all of
 * it. A route that lost its way has to find a new one through the same
 * area, so the routes that crossed the regions of its earlier way are left
 * open with it: kept in place they could box it in, and the search does not
 * move a kept route to make room.
 *
 * Returns the number of seeded routes.
 */
export function seedSerializedPlan(
  graph: SerializedHyperGraph,
  seed: PortPointPlanSeed,
): number {
  const regionById: Record<string, SerializedRegion> = {}
  for (const region of graph.regions) {
    regionById[region.regionId] ??= region
  }
  const portById: Record<string, SerializedPort> = {}
  for (const port of graph.ports) portById[port.portId] = port
  // Terminal regions carry the index the graph gave their net.
  const netIndexByNetId: Record<string, number> = {}
  for (const region of graph.regions) {
    if (typeof region.d?._tinyTerminalNetId !== "string") continue
    netIndexByNetId[region.d._tinyTerminalNetId] = region.d.netId
  }
  // Earlier copper already has its assignments.
  const assignedConnectionIds = new Set(
    graph.regions.flatMap((region) =>
      (region.assignments ?? []).map((assignment) => assignment.connectionId),
    ),
  )
  const seedByConnectionId: Record<string, PortPointPlanSeed> = {}
  for (const crossing of seed) {
    seedByConnectionId[crossing.connectionId] ??= []
    seedByConnectionId[crossing.connectionId]!.push(crossing)
  }

  const reopenedRegionIds = new Set<string>()
  const keptRoutes: {
    connectionId: string
    routeSeed: PortPointPlanSeed
    routeAssignments: SeededRouteAssignment[]
  }[] = []
  for (const connection of graph.connections ?? []) {
    const routeSeed = seedByConnectionId[connection.connectionId]
    if (!routeSeed || assignedConnectionIds.has(connection.connectionId)) {
      continue
    }
    const netId = connection.mutuallyConnectedNetworkId
    if (netId === undefined) continue
    const routeAssignments = getSeededRouteAssignments({
      routeSeed,
      routeNetIndex: netIndexByNetId[netId],
      regionById,
      portById,
    })
    if (!routeAssignments) {
      for (const crossing of routeSeed) {
        reopenedRegionIds.add(crossing.regionId)
      }
      continue
    }
    keptRoutes.push({
      connectionId: connection.connectionId,
      routeSeed,
      routeAssignments,
    })
  }

  let seededRouteCount = 0
  for (const { connectionId, routeSeed, routeAssignments } of keptRoutes) {
    if (
      routeSeed.some((crossing) => reopenedRegionIds.has(crossing.regionId))
    ) {
      continue
    }
    for (const { region, regionPort1Id, regionPort2Id } of routeAssignments) {
      region.assignments = [
        ...(region.assignments ?? []),
        { connectionId, regionPort1Id, regionPort2Id },
      ]
    }
    seededRouteCount++
  }
  return seededRouteCount
}
