import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { PortPointPlanSeed } from "./PortPointPlanSeed"
import type { SeededRouteAssignment } from "./SeededRouteAssignment"
import { findSeedPortId } from "./findSeedPortId"

type SerializedRegion = SerializedHyperGraph["regions"][number]
type SerializedPort = SerializedHyperGraph["ports"][number]

/**
 * The crossings of one route of the earlier plan, on the new graph. The
 * route is kept only whole: undefined when a region it crossed is gone or
 * reserved for another net, or a crossing has no port any more.
 */
export function getSeededRouteAssignments({
  routeSeed,
  routeNetIndex,
  regionById,
  portById,
}: {
  routeSeed: PortPointPlanSeed
  routeNetIndex: number | undefined
  regionById: Record<string, SerializedRegion>
  portById: Record<string, SerializedPort>
}): SeededRouteAssignment[] | undefined {
  const routeAssignments: SeededRouteAssignment[] = []
  for (const crossing of routeSeed) {
    const region = regionById[crossing.regionId]
    if (!region) return undefined
    const reservedNetIndex = region.d?.netId
    if (reservedNetIndex !== undefined && reservedNetIndex !== routeNetIndex) {
      return undefined
    }
    const regionPort1Id = findSeedPortId({
      region,
      seedPort: crossing.port1,
      portById,
    })
    const regionPort2Id = findSeedPortId({
      region,
      seedPort: crossing.port2,
      portById,
    })
    if (regionPort1Id === undefined || regionPort2Id === undefined) {
      return undefined
    }
    routeAssignments.push({ region, regionPort1Id, regionPort2Id })
  }
  return routeAssignments
}
