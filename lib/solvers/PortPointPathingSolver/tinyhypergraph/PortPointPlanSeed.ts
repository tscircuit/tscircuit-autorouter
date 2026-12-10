type SeedPort = { portId: string; x: number; y: number; z: number }

/**
 * The region crossings of a solved plan. Ports are kept by position, so the
 * seed still applies where a later mesh has the same regions and crossings.
 * The id tells apart ports that share a position, such as the terminals of
 * two connections of one net.
 */
export type PortPointPlanSeed = {
  regionId: string
  connectionId: string
  port1: SeedPort
  port2: SeedPort
}[]
