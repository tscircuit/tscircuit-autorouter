import type { SerializedHyperGraph } from "@tscircuit/hypergraph"
import { getConnectionPointLayers, type SimpleRouteConnection } from "lib/types"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import { checkIfConnectionPointIsInRegion } from "../hgportpointpathingsolver/checkIfConnectionPointIsInRegion"
import type { HgPortPointPathingSolverParams } from "../hgportpointpathingsolver/types"

type TerminalConnection = NonNullable<
  SerializedHyperGraph["connections"]
>[number] & {
  simpleRouteConnection?: SimpleRouteConnection
}

/** A multilayer terminal already conducts at its centre. Keep its alternative
 * graph entries together instead of committing it to the first surface cell.
 * These virtual regions add no copper and are excluded from detailed cells. */
export function addMultilayerTerminalAccess({
  serializedGraph,
  params,
}: {
  serializedGraph: SerializedHyperGraph
  params: HgPortPointPathingSolverParams
}): void {
  const serializedRegions = new Map(
    serializedGraph.regions.map((region) => [region.regionId, region]),
  )
  const serializedPorts = new Map(
    serializedGraph.ports.map((port) => [port.portId, port]),
  )
  for (const connection of serializedGraph.connections ?? []) {
    const terminals = (connection as TerminalConnection).simpleRouteConnection
      ?.pointsToConnect
    if (!terminals || terminals.length !== 2) {
      throw new Error(
        `Terminal access requires two declared endpoints for ${connection.connectionId}`,
      )
    }
    for (const endpoint of [0, 1] as const) {
      const point = terminals[endpoint]
      const layers = getConnectionPointLayers(point)
      if (layers.length < 2) continue
      const zs = layers.map((layer) =>
        mapLayerNameToZ(layer, params.layerCount),
      )
      const candidates = params.graph.regions.flatMap((region) => {
        if (
          !checkIfConnectionPointIsInRegion({
            point,
            region,
            layerCount: params.layerCount,
            pointZLayers: zs,
          })
        )
          return []
        return region.d.availableZ
          .filter(
            (z) =>
              zs.includes(z) && region.ports.some((port) => port.d.z === z),
          )
          .map((z) => ({ region, z }))
      })
      // One physical cell can offer several layers too. Its terminal barrel
      // conducts between them without constructing a via in the empty cell.
      if (candidates.length < 2) continue
      const side = endpoint === 0 ? "start" : "end"
      const portId = `tiny-terminal:${side}-port:${connection.connectionId}`
      const port = serializedPorts.get(portId)
      if (!port)
        throw new Error(`Missing terminal port for ${connection.connectionId}`)
      const leafId = `tiny-terminal:${side}-region:${connection.connectionId}`
      const leaf = serializedRegions.get(leafId)
      if (!leaf)
        throw new Error(
          `Missing terminal region for ${connection.connectionId}`,
        )
      const oldRegion = serializedRegions.get(port.region1Id)
      if (!oldRegion)
        throw new Error(
          `Missing terminal entry region for ${connection.connectionId}`,
        )
      oldRegion.pointIds = oldRegion.pointIds.filter((id) => id !== portId)
      const accessId = `terminal-copper:${side}:${connection.connectionId}`
      const access = {
        regionId: accessId,
        pointIds: [portId],
        d: {
          ...leaf.d,
          capacityMeshNodeId: accessId,
          availableZ: [...new Set(candidates.map((candidate) => candidate.z))],
          isConductiveTerminal: true,
          // Proxy area for the existing terminal barrel in the global cost
          // model; this region never becomes a new detailed-routing cell.
          width: params.minViaPadDiameter ?? 0.3,
          height: params.minViaPadDiameter ?? 0.3,
        },
      }
      port.region1Id = accessId
      if (endpoint === 0) connection.startRegionId = accessId
      else connection.endRegionId = accessId
      for (const [index, candidate] of candidates.entries()) {
        const region = serializedRegions.get(candidate.region.regionId)
        if (!region)
          throw new Error(
            `Missing multilayer terminal entry ${candidate.region.regionId}`,
          )
        const entryId = `${accessId}:entry:${index}`
        access.pointIds.push(entryId)
        region.pointIds.push(entryId)
        serializedGraph.ports.push({
          portId: entryId,
          region1Id: candidate.region.regionId,
          region2Id: accessId,
          d: { ...port.d, portId: entryId, z: candidate.z },
        })
      }
      serializedGraph.regions.push(access)
    }
  }
}
