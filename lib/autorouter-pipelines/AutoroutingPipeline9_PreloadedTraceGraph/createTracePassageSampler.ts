import {
  pointToSegmentDistance,
  segmentToBoxMinDistance,
} from "@tscircuit/math-utils"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import { mapLayerNameToZ } from "lib/utils/mapLayerNameToZ"
import { createObstacleIndex } from "./createObstacleIndex"
import { createPreloadedCopperIndex } from "./createPreloadedCopperLookup"
import { COPPER_SAMPLE_SPACING, getOddSampleCount } from "./getOddSampleCount"

/** Candidate trace centres on a regular grid over one single-layer node. */
export type TracePassageSamples = {
  columns: number
  rows: number
  /**
   * Indexed `column * rows + row`, from the node's minimum X and Y. True
   * where a trace centred on the sample clears the immutable copper of other
   * nets on the node's layer.
   */
  isClearOfCopper: boolean[]
  /** An immutable wire on the node's layer runs through the node. */
  containsFixedWire: boolean
  /**
   * Some sample clears the immutable copper and the pads on the node's layer
   * as well. Without one, no trace of another net can cross the node.
   */
  hasTracePassage: boolean
}

/** Undefined for a node that is not a plain single-layer node or that no immutable copper reaches. */
export type TracePassageSampler = (
  node: CapacityMeshNode,
) => TracePassageSamples | undefined

/**
 * Immutable copper keeps other nets out of a band around it. The sampler
 * reports where in a single-layer node a new trace can still run.
 * Coordinates are board-world mm (+X right, +Y up).
 */
export function createTracePassageSampler({
  srj,
  connMap,
  traceWidth,
  viaDiameter,
}: {
  srj: SimpleRouteJson
  connMap: ConnectivityMap
  traceWidth: number
  viaDiameter: number
}): TracePassageSampler {
  const traceReach =
    traceWidth / 2 +
    (srj.minTraceToPadEdgeClearance ??
      srj.defaultObstacleMargin ??
      RELAXED_DRC_OPTIONS.traceClearance)
  const copper = createPreloadedCopperIndex({ srj, connMap, viaDiameter })
  const activeNets = new Set(
    srj.connections.map(
      ({ name }) => connMap.getNetConnectedToId(name) ?? name,
    ),
  )
  const obstacles = createObstacleIndex(srj.obstacles)

  return (node): TracePassageSamples | undefined => {
    if (
      !copper ||
      node.availableZ.length !== 1 ||
      node._containsTarget ||
      node._containsObstacle ||
      node._isVirtualOffboard
    ) {
      return undefined
    }
    const z = node.availableZ[0]!
    const minX = node.center.x - node.width / 2
    const minY = node.center.y - node.height / 2
    // Saved copper of a net this run still routes is its own to join.
    const fixedCopper = copper
      .search(
        minX - traceReach,
        minY - traceReach,
        minX + node.width + traceReach,
        minY + node.height + traceReach,
      )
      .filter(
        ({ route, minZ, maxZ }) =>
          route.isFixed === true &&
          z >= minZ &&
          z <= maxZ &&
          !activeNets.has(route.rootConnectionName ?? route.connectionName),
      )
    if (fixedCopper.length === 0) return undefined
    const nearbyPads = (
      obstacles?.search(
        minX - traceReach,
        minY - traceReach,
        minX + node.width + traceReach,
        minY + node.height + traceReach,
      ) ?? []
    ).filter((obstacle) =>
      (
        obstacle.zLayers ??
        obstacle.layers.map((layer) => mapLayerNameToZ(layer, srj.layerCount))
      ).includes(z),
    )

    const columns = getOddSampleCount(node.width, COPPER_SAMPLE_SPACING)
    const rows = getOddSampleCount(node.height, COPPER_SAMPLE_SPACING)
    const isClearOfCopper: boolean[] = []
    let hasTracePassage = false
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < rows; row++) {
        const sample = {
          x: minX + ((column + 0.5) * node.width) / columns,
          y: minY + ((row + 0.5) * node.height) / rows,
        }
        const isClear = !fixedCopper.some(
          ({ start, end, radius }) =>
            pointToSegmentDistance(sample, start, end) <
            radius + traceReach - 1e-9,
        )
        isClearOfCopper.push(isClear)
        if (!isClear || hasTracePassage) continue
        hasTracePassage = !nearbyPads.some(
          (obstacle) =>
            getSegmentToObstacleDistance({
              start: sample,
              end: sample,
              obstacle,
            }) <
            traceReach - 1e-9,
        )
      }
    }
    const containsFixedWire = fixedCopper.some(
      ({ kind, start, end }) =>
        kind === "wire" &&
        segmentToBoxMinDistance(start, end, {
          center: node.center,
          width: node.width,
          height: node.height,
        }) <= 1e-9,
    )
    return {
      columns,
      rows,
      isClearOfCopper,
      containsFixedWire,
      hasTracePassage,
    }
  }
}
