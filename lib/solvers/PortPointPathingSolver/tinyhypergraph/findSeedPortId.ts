import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import type { PortPointPlanSeed } from "./PortPointPlanSeed"

type SerializedRegion = SerializedHyperGraph["regions"][number]
type SerializedPort = SerializedHyperGraph["ports"][number]

/** Coordinates closer than this (mm) are one crossing. */
const SAME_CROSSING_EPSILON = 1e-6

/**
 * The port of the region where the earlier plan crossed. Ports can share a
 * point, such as the terminals of two connections of one net; there the
 * earlier port id tells which one is meant.
 */
export function findSeedPortId({
  region,
  seedPort,
  portById,
}: {
  region: SerializedRegion
  seedPort: PortPointPlanSeed[number]["port1"]
  portById: Record<string, SerializedPort>
}): string | undefined {
  const portIds = region.pointIds.filter((portId) => {
    const port = portById[portId]
    return (
      port !== undefined &&
      port.d.z === seedPort.z &&
      Math.abs(port.d.x - seedPort.x) <= SAME_CROSSING_EPSILON &&
      Math.abs(port.d.y - seedPort.y) <= SAME_CROSSING_EPSILON
    )
  })
  if (portIds.includes(seedPort.portId)) return seedPort.portId
  if (portIds.length !== 1) return undefined
  return portIds[0]
}
