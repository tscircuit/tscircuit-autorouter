export type CapacityMeshNodeId = string

export interface CapacityMesh {
  nodes: CapacityMeshNode[]
  edges: CapacityMeshEdge[]
}

export interface CapacityMeshNode {
  capacityMeshNodeId: string
  center: { x: number; y: number }
  width: number
  height: number
  layer: string
  availableZ: number[]

  _depth?: number

  _completelyInsideObstacle?: boolean
  /**
   * Share (0 to 1) of the node's sampled through-via centres that clear
   * immutable copper; zero when pads and copper together leave no sampled
   * centre. Missing means 1. Set by `setRegionViaAreaFractions`. The pathing
   * cost model raises it to a floor of 0.01, so a zero makes vias costly, not
   * impossible, there; `splitNodesWithoutThroughViaSite` later splits a
   * planned via node with a zero into one node per layer.
   */
  viaAreaFraction?: number
  /**
   * The node this one was cut from along immutable copper
   * (`cutNodesAlongFixedCopper`). When a piece cannot carry its plan, a
   * re-plan joins the pieces back into it (`replanAroundFailedNode`).
   */
  _uncutNode?: CapacityMeshNode
  /** Joined back from its pieces: `cutNodesAlongFixedCopper` leaves it whole. */
  _isRejoinedCut?: boolean
  _containsObstacle?: boolean
  _containsTarget?: boolean
  _targetConnectionName?: string
  _strawNode?: boolean
  _strawParentCapacityMeshNodeId?: CapacityMeshNodeId
  _isVirtualOffboard?: boolean
  _offboardNetName?: string

  _adjacentNodeIds?: CapacityMeshNodeId[]

  _offBoardConnectionId?: string
  _offBoardConnectedCapacityMeshNodeIds?: CapacityMeshNodeId[]

  _qfpRegionType?: "center" | "pad" | "pad-gap" | "corner"
  _isNarrowQfpPadGap?: boolean
  /**
   * Inside the ring between a via-in-pad land and its pad edge, where that
   * ring is thinner than a trace (ViaInPadRingSolver). Routes only cross it,
   * so its long-side edges are not cramped.
   */
  _isViaInPadRing?: boolean
  _soicRegionType?: "center" | "pad" | "pad-gap"
  _isComponentTopologyNode?: boolean
  _connectedTo?: string[]

  _parent?: CapacityMeshNode
}

export interface CapacityMeshEdge {
  capacityMeshEdgeId: string
  nodeIds: [CapacityMeshNodeId, CapacityMeshNodeId]
  isOffboardEdge?: boolean
  offboardNetName?: string
}
