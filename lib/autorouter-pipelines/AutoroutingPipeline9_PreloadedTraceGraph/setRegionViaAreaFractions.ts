import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { HyperGraphHg } from "lib/solvers/PortPointPathingSolver/hgportpointpathingsolver/types"
import type { SimpleRouteJson } from "lib/types"
import { createViaSiteSampler } from "./createViaSiteSampler"

/**
 * Pads and immutable copper leave only part of a mesh region for through
 * vias, on whatever layer they sit. Tell the pathing graph how much, so its
 * via cost reflects the sites that exist instead of the region's full area.
 *
 * The fraction is the share of sampled via centres that clear all immutable
 * copper; a region where pads leave no sampled site at all gets zero. The
 * pathing cost model raises zero to a small positive floor, so such a
 * region stays expensive for vias rather than closed to them.
 *
 * The value is written onto `region.d`, which `buildHyperGraph` shares with
 * the pipeline's `capacityNodes` (except for nodes with `_connectedTo`, which
 * it copies). That is deliberate: after this pathing pass,
 * `refineFixedWireViaSites` hands those nodes to
 * `splitNodesWithoutThroughViaSite`, which splits a planned via node with a
 * zero fraction into one node per layer.
 */
export function setRegionViaAreaFractions({
  graph,
  srj,
  connMap,
  viaDiameter,
}: {
  graph: HyperGraphHg
  srj: SimpleRouteJson
  connMap: ConnectivityMap
  viaDiameter: number
}): void {
  const sampleViaSites = createViaSiteSampler({ srj, connMap, viaDiameter })
  for (const region of graph.regions) {
    const samples = sampleViaSites(region.d)
    if (!samples) continue
    const sampleCount = samples.isClearOfCopper.length
    const clearSampleCount = samples.isClearOfCopper.filter(Boolean).length
    if (samples.hasViaSite && clearSampleCount === sampleCount) continue
    // Immutable copper takes its share of the area. Pads only count when
    // they leave no site at all: between pads one exact site is enough.
    region.d.viaAreaFraction = samples.hasViaSite
      ? clearSampleCount / sampleCount
      : 0
  }
}
