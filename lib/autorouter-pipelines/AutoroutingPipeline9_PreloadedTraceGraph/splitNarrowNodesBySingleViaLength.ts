import type { CapacityMeshNode } from "lib/types"

/**
 * A through via in a corridor narrower than two vias fills the corridor's
 * width on every layer. Cut such multi-layer nodes along their length into
 * pieces too small for two vias, so that one piece holds one via and the
 * plan can keep other nets out of exactly that piece.
 *
 * `viaPitch` is the smallest centre distance of two vias in mm.
 */
export function splitNarrowNodesBySingleViaLength({
  nodes,
  viaPitch,
}: {
  nodes: CapacityMeshNode[]
  viaPitch: number
}): CapacityMeshNode[] {
  return nodes.flatMap((node): CapacityMeshNode[] => {
    const narrowSide = Math.min(node.width, node.height)
    if (
      node.availableZ.length < 2 ||
      node._containsTarget ||
      node._containsObstacle ||
      node._isVirtualOffboard ||
      narrowSide >= viaPitch ||
      Math.hypot(node.width, node.height) < viaPitch
    ) {
      return [node]
    }
    const isHorizontal = node.width > node.height
    const length = Math.max(node.width, node.height)
    // Pieces of a corridor almost two vias wide would shrink towards zero
    // length. Half a pitch is enough: two vias then share a piece only from
    // opposite corners.
    const maxPieceLength = Math.max(
      Math.sqrt(viaPitch ** 2 - narrowSide ** 2),
      viaPitch / 2,
    )
    // Strictly shorter pieces keep the diagonal under the via pitch.
    const pieceCount = Math.floor(length / maxPieceLength) + 1
    const pieceLength = length / pieceCount
    const start = (isHorizontal ? node.center.x : node.center.y) - length / 2
    return Array.from({ length: pieceCount }, (_, pieceIndex) => {
      const pieceCenter = start + pieceLength * (pieceIndex + 0.5)
      return {
        ...node,
        capacityMeshNodeId: `${node.capacityMeshNodeId}__site_${pieceIndex}`,
        center: isHorizontal
          ? { x: pieceCenter, y: node.center.y }
          : { x: node.center.x, y: pieceCenter },
        width: isHorizontal ? pieceLength : node.width,
        height: isHorizontal ? node.height : pieceLength,
        availableZ: [...node.availableZ],
      }
    })
  })
}
