import type { SimpleRouteJson, SimplifiedPcbTraces } from "lib/types"
import {
  getUniqueValidZLayersFromLayerNames,
  mapLayerNameToZ,
} from "lib/utils/mapLayerNameToZ"

export type BusLayersByConnection = ReadonlyMap<string, ReadonlySet<number>>

export function getBusLayersByConnection(
  srj: SimpleRouteJson,
  pointPairs: SimpleRouteJson["connections"],
): BusLayersByConnection {
  const byBusMember = new Map<string, ReadonlySet<number>>()
  for (const bus of srj.buses ?? []) {
    if (bus.allowedLayers === undefined) continue
    const layers = getUniqueValidZLayersFromLayerNames(
      bus.allowedLayers,
      srj.layerCount,
    )
    for (const name of bus.connectionNames) {
      const previous = byBusMember.get(name)
      byBusMember.set(
        name,
        new Set(layers.filter((z) => !previous || previous.has(z))),
      )
    }
  }

  const restrictions = new Map(byBusMember)
  for (const connection of pointPairs) {
    const names = [
      connection.name,
      connection.rootConnectionName,
      ...(connection.__rootConnectionNames ?? []),
    ]
    let allowed: number[] | undefined
    for (const name of names) {
      const layers = name === undefined ? undefined : byBusMember.get(name)
      if (!layers) continue
      allowed = allowed ? allowed.filter((z) => layers.has(z)) : [...layers]
    }
    if (!allowed) continue
    if (allowed.length === 0) {
      throw new Error(
        `Connection "${connection.name}" has no allowed bus routing layers`,
      )
    }
    restrictions.set(connection.name, new Set(allowed))
  }
  return restrictions
}

export function assertBusWireLayers(
  traces: SimplifiedPcbTraces,
  restrictions: BusLayersByConnection,
  layerCount: number,
): void {
  for (const trace of traces) {
    const allowed = restrictions.get(trace.connection_name)
    if (!allowed) continue
    for (let i = 1; i < trace.route.length; i++) {
      const from = trace.route[i - 1]!
      const to = trace.route[i]!
      if (from.route_type !== "wire" || to.route_type !== "wire") continue
      if (
        from.layer !== to.layer ||
        Math.hypot(to.x - from.x, to.y - from.y) <= 1e-6
      )
        continue
      if (!allowed.has(mapLayerNameToZ(from.layer, layerCount))) {
        throw new Error(
          `Connection "${trace.connection_name}" routed a wire on forbidden bus layer "${from.layer}"`,
        )
      }
    }
  }
}
