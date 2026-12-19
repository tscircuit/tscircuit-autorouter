import { MinHeap } from "tiny-hypergraph/lib/MinHeap"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import type { PortId, RouteId } from "tiny-hypergraph/lib/types"

type Approach = { portId: PortId; cost: number }

/** Limit work per destination independently of the board's size. */
const MAX_APPROACH_PORTS = 128
const DISTANCE_WEIGHT = 2

/**
 * A straight-line heuristic misses the cost of entering a pad through a
 * cramped crossing. A* can then visit every ordinary port on the board before
 * paying that cost. Find a lower bound on the unavoidable part of the cost
 * with a bounded reverse Dijkstra search from the destination.
 */
export class GoalAwarePortPointRoutingSolver extends PreparedPortPointRoutingSolver {
  private generation = -1
  private readonly approachCosts = new Map<PortId, number>()
  private frontierCost = 0
  private isolatedGoal = false
  private reverseBlockerSearch = false

  override _step(): void {
    super._step()
    const { state } = this
    if (
      !this.isolatedGoal ||
      this.generation !== state.candidateBestCostGeneration ||
      state.currentRouteId === undefined
    )
      return

    // Even the relaxed graph has no way into the destination. Look for
    // movable owners from inside the cut, avoiding a flood of the open side.
    // Only the blocker search runs backwards. Route commits stay in order.
    state.candidateQueue.clear()
    this.reverseBlockerSearch = true
    try {
      this.onOutOfCandidates()
    } finally {
      this.reverseBlockerSearch = false
    }
  }

  protected override getRouteStartPortId(routeId: RouteId): PortId {
    return this.reverseBlockerSearch
      ? super.getRouteEndPortId(routeId)
      : super.getRouteStartPortId(routeId)
  }

  protected override getRouteEndPortId(routeId: RouteId): PortId {
    return this.reverseBlockerSearch
      ? super.getRouteStartPortId(routeId)
      : super.getRouteEndPortId(routeId)
  }

  override computeH(portId: PortId): number {
    const distance = super.computeH(portId)
    const routeId = this.state.currentRouteId
    if (routeId === undefined || this.partialRipRoutePlans.has(routeId)) {
      return distance
    }
    // Occupancy can change between attempts, including rerips of the same net.
    if (this.generation !== this.state.candidateBestCostGeneration) {
      this.generation = this.state.candidateBestCostGeneration
      this.isolatedGoal = !this.findApproachCosts(routeId)
    }
    // Weighted A* emphasizes progress across the board. Keep the local
    // congestion and via costs at their actual weight.
    return (
      DISTANCE_WEIGHT * distance +
      (this.approachCosts.get(portId) ?? this.frontierCost)
    )
  }

  private findApproachCosts(routeId: RouteId): boolean {
    const { state, topology, problem } = this
    const start = this.getRouteStartPortId(routeId)
    const queue = new MinHeap<Approach>([], (a, b) => a.cost - b.cost)
    const best = new Map<PortId, number>()
    this.approachCosts.clear()
    queue.queue({ portId: state.goalPortId, cost: 0 })

    while (queue.length > 0) {
      const { portId, cost } = queue.dequeue()!
      if (this.approachCosts.has(portId)) continue
      // All unsettled ports cost at least as much as the cheapest frontier
      // entry. The forward search remains free to take arbitrarily long detours.
      this.frontierCost = cost
      if (this.approachCosts.size >= MAX_APPROACH_PORTS || portId === start) {
        return true
      }
      this.approachCosts.set(portId, cost)

      // Relax the direction of entry at each port. Every legal route is still
      // represented, so this can only underestimate the true remaining cost.
      for (const region of topology.incidentPortRegion[portId]!) {
        if (this.isRegionReservedForDifferentNet(region)) continue
        for (const prev of topology.regionIncidentPorts[region]!) {
          if (this.approachCosts.has(prev)) continue
          if (prev !== start) {
            const net = state.portAssignment[prev]!
            if (net !== -1 && net !== state.currentRouteNetId) continue
            if (problem.portSectionMask[prev] === 0) continue
            if (this.isPortReservedForDifferentNet(prev)) continue
          }

          // Score the forward step prev -> portId. Its distance is already
          // covered by the straight-line heuristic.
          const stepCost = this.computeG(
            { portId: prev, nextRegionId: region, g: 0, h: 0, f: 0 },
            portId,
            Number.POSITIVE_INFINITY,
            0,
          )
          const nextCost = cost + stepCost
          if (nextCost >= (best.get(prev) ?? Number.POSITIVE_INFINITY)) continue
          best.set(prev, nextCost)
          queue.queue({ portId: prev, cost: nextCost })
        }
      }
    }
    return false
  }
}
