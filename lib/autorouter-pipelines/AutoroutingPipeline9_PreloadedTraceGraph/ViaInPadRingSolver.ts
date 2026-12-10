import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type { CapacityMeshNode, Obstacle } from "lib/types"
import { isExistingMultilayerObstacle } from "lib/utils/isExistingMultilayerObstacle"

type BoardPointKey = string

const RING_EPSILON = 1e-6

export type ViaInPadRingSolverParams = {
  nodes: CapacityMeshNode[]
  obstacles: Obstacle[]
  minTraceWidth: number
  connMap: ConnectivityMap
}

/** Pads that hold a smaller multi-layer land of their own net at their
 * center (a via in pad) with a ring around it thinner than a trace. A ring a
 * trace fits in already has ordinary ports. */
function getThinRingPads({
  obstacles,
  minTraceWidth,
  connMap,
}: Omit<ViaInPadRingSolverParams, "nodes">): Obstacle[] {
  const landsByCenter = new Map<BoardPointKey, Obstacle[]>()
  for (const obstacle of obstacles) {
    if (!isExistingMultilayerObstacle(obstacle)) continue
    const key = `${obstacle.center.x}:${obstacle.center.y}`
    const lands = landsByCenter.get(key)
    if (lands) lands.push(obstacle)
    else landsByCenter.set(key, [obstacle])
  }
  return obstacles.filter((pad) => {
    if (isExistingMultilayerObstacle(pad)) return false
    const lands = landsByCenter.get(`${pad.center.x}:${pad.center.y}`)
    return lands?.some(
      (land) =>
        land.width < pad.width &&
        land.height < pad.height &&
        Math.max(pad.width - land.width, pad.height - land.height) / 2 <
          minTraceWidth &&
        land.connectedTo.some((landId) =>
          pad.connectedTo.some((padId) =>
            connMap.areIdsConnected(landId, padId),
          ),
        ),
    )
  })
}

/** True for a node inside a thin-ring pad that is not the land itself. */
function isInsideRing({
  node,
  pads,
}: {
  node: CapacityMeshNode
  pads: Obstacle[]
}): boolean {
  if (node._containsTarget) return false
  const left = node.center.x - node.width / 2
  const right = node.center.x + node.width / 2
  const bottom = node.center.y - node.height / 2
  const top = node.center.y + node.height / 2
  return pads.some(
    (pad) =>
      left >= pad.center.x - pad.width / 2 - RING_EPSILON &&
      right <= pad.center.x + pad.width / 2 + RING_EPSILON &&
      bottom >= pad.center.y - pad.height / 2 - RING_EPSILON &&
      top <= pad.center.y + pad.height / 2 + RING_EPSILON,
  )
}

/**
 * Marks the nodes in the ring between a via-in-pad land and its pad edge when
 * that ring is thinner than a trace. On the layers the pad does not cover, a
 * trace can only cross that ring out of the land, and once the ring is cut to
 * meet the node ratio limit its edges are too short for an ordinary port, so
 * every way out of the land reads as cramped. Subdivision keeps the mark on
 * the pieces, and AvailableSegmentPointSolver gives the edges that cross the
 * ring an ordinary port.
 */
export class ViaInPadRingSolver extends BaseSolver {
  readonly params: ViaInPadRingSolverParams
  ringPads: Obstacle[] = []
  outputNodes: CapacityMeshNode[] = []

  constructor(params: ViaInPadRingSolverParams) {
    super()
    this.params = params
  }

  override _step(): void {
    const { nodes, ...ringParams } = this.params
    this.ringPads = getThinRingPads(ringParams)
    this.outputNodes = nodes.map((node) =>
      isInsideRing({ node, pads: this.ringPads })
        ? { ...node, _isViaInPadRing: true }
        : node,
    )
    this.stats = {
      ringPadCount: this.ringPads.length,
      ringNodeCount: this.outputNodes.filter((node) => node._isViaInPadRing)
        .length,
    }
    this.solved = true
  }

  override visualize(): GraphicsObject {
    return {
      rects: [
        ...this.ringPads.map((pad) => ({
          center: pad.center,
          width: pad.width,
          height: pad.height,
          stroke: "rgba(200, 120, 0, 0.8)",
          label: "thin via-in-pad ring",
        })),
        ...this.outputNodes
          .filter((node) => node._isViaInPadRing)
          .map((node) => ({
            center: node.center,
            width: node.width,
            height: node.height,
            layer: `z${node.availableZ.join(",")}`,
            fill: "rgba(255, 160, 0, 0.25)",
            label: node.capacityMeshNodeId,
          })),
      ],
    }
  }
}
