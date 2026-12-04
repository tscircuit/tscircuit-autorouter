import type {
  Candidate,
  TinyHyperGraphSolver,
  TinyHyperGraphSolverOptions,
} from "tiny-hypergraph/lib/core"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import type {
  HopId,
  PortId,
  RegionId,
  RouteId,
} from "tiny-hypergraph/lib/types"

type ReverseCandidate = {
  hopId: HopId
  portId: PortId
  prevRegionId: RegionId | undefined
  nextRegionId: RegionId
  g: number
  h: number
  f: number
  nextTowardGoal: ReverseCandidate | undefined
}

type HopGEntry = {
  hopId: HopId
  g: number
}

type BidirectionalRouteSearch = {
  routeId: RouteId
  netId: number
  startPortId: PortId
  startRegionId: RegionId
  goalPortId: PortId
  startX: number
  startY: number
  forwardSettledByPortId: Map<PortId, Candidate>
  forwardSettledByRegionId: Map<RegionId, Candidate[]>
  reverseSettledByPortId: Map<PortId, ReverseCandidate>
  reverseSettledByRegionId: Map<RegionId, ReverseCandidate[]>
  reverseHeap: ReverseMinHeap
  forwardGHeap: HopGMinHeap
  reverseGHeap: HopGMinHeap
  reverseBestCostByHopId: Map<HopId, number>
  reverseClosedHopIds: Set<HopId>
  bestJoinedCandidate: Candidate | undefined
  bestJoinedCost: number
}

export type BidirectionalPreparedRoutingStats = {
  bidirectionalActivationCount: number
  bidirectionalCompletedRouteCount: number
  bidirectionalFastOutOfCandidatesCount: number
  bidirectionalForwardExpansionCount: number
  bidirectionalReverseExpansionCount: number
}

class ReverseMinHeap {
  private items: ReverseCandidate[] = []

  get length(): number {
    return this.items.length
  }

  peek(): ReverseCandidate | undefined {
    return this.items[0]
  }

  push(candidate: ReverseCandidate): void {
    this.items.push(candidate)
    this.siftUp(this.items.length - 1)
  }

  pop(): ReverseCandidate | undefined {
    const top = this.items[0]
    if (!top) return undefined
    const last = this.items.pop()!
    if (this.items.length > 0) {
      this.items[0] = last
      this.siftDown(0)
    }
    return top
  }

  private siftUp(startIndex: number): void {
    const candidate = this.items[startIndex]!
    let index = startIndex
    while (index > 0) {
      const parentIndex = (index - 1) >> 1
      const parent = this.items[parentIndex]!
      if (compareReverseCandidates(parent, candidate) <= 0) break
      this.items[index] = parent
      index = parentIndex
    }
    this.items[index] = candidate
  }

  private siftDown(startIndex: number): void {
    const candidate = this.items[startIndex]!
    let index = startIndex
    while (true) {
      const leftIndex = index * 2 + 1
      if (leftIndex >= this.items.length) break
      const rightIndex = leftIndex + 1
      const smallestChildIndex =
        rightIndex < this.items.length &&
        compareReverseCandidates(
          this.items[rightIndex]!,
          this.items[leftIndex]!,
        ) < 0
          ? rightIndex
          : leftIndex
      const smallestChild = this.items[smallestChildIndex]!
      if (compareReverseCandidates(candidate, smallestChild) <= 0) break
      this.items[index] = smallestChild
      index = smallestChildIndex
    }
    this.items[index] = candidate
  }
}

class HopGMinHeap {
  private items: HopGEntry[] = []

  get length(): number {
    return this.items.length
  }

  peek(): HopGEntry | undefined {
    return this.items[0]
  }

  push(entry: HopGEntry): void {
    this.items.push(entry)
    this.siftUp(this.items.length - 1)
  }

  pop(): HopGEntry | undefined {
    const top = this.items[0]
    if (!top) return undefined
    const last = this.items.pop()!
    if (this.items.length > 0) {
      this.items[0] = last
      this.siftDown(0)
    }
    return top
  }

  private siftUp(startIndex: number): void {
    const entry = this.items[startIndex]!
    let index = startIndex
    while (index > 0) {
      const parentIndex = (index - 1) >> 1
      const parent = this.items[parentIndex]!
      if (parent.g <= entry.g) break
      this.items[index] = parent
      index = parentIndex
    }
    this.items[index] = entry
  }

  private siftDown(startIndex: number): void {
    const entry = this.items[startIndex]!
    let index = startIndex
    while (true) {
      const leftIndex = index * 2 + 1
      if (leftIndex >= this.items.length) break
      const rightIndex = leftIndex + 1
      const smallestChildIndex =
        rightIndex < this.items.length &&
        this.items[rightIndex]!.g < this.items[leftIndex]!.g
          ? rightIndex
          : leftIndex
      const smallestChild = this.items[smallestChildIndex]!
      if (entry.g <= smallestChild.g) break
      this.items[index] = smallestChild
      index = smallestChildIndex
    }
    this.items[index] = entry
  }
}

const compareReverseCandidates = (
  left: ReverseCandidate,
  right: ReverseCandidate,
): number => {
  if (left.f !== right.f) return left.f - right.f
  return left.g - right.g
}

const DEFAULT_STALL_STEP_THRESHOLD = 4_096

class BidirectionalPreparedFinalRouteSolver extends PreparedPortPointRoutingSolver {
  private readonly innerHelper = new BidirectionalHelperState()
  remainingReripBudget = 0
  STALL_STEP_THRESHOLD = DEFAULT_STALL_STEP_THRESHOLD

  hasPartialRipPlan(routeId: RouteId): boolean {
    return this.partialRipRoutePlans.has(routeId)
  }

  getRouteStartPortForBidirectional(routeId: RouteId): PortId {
    return this.getRouteStartPortId(routeId)
  }

  usesSegmentDistanceInG(): boolean {
    return this.ADD_SEGMENT_DISTANCE_TO_G
  }

  override _step(): void {
    stepSolverWithBidirectionalFallback(
      this,
      this.innerHelper,
      () => super._step(),
      (routeId) => this.partialRipRoutePlans.has(routeId),
    )
  }

  override onOutOfCandidates(): void {
    this.innerHelper.clear()
    super.onOutOfCandidates()
    if (this.state.ripCount >= this.remainingReripBudget) {
      this.failed = true
      this.error = "Congestion-aware final routing exhausted its rerip budget"
    }
  }

  override onPathFound(finalCandidate: Candidate): void {
    handleBidirectionalOnPathFound(
      this,
      this.innerHelper,
      finalCandidate,
      (candidate) => super.onPathFound(candidate),
    )
  }

  override resetRoutingStateForRerip(): void {
    this.innerHelper.clear()
    super.resetRoutingStateForRerip()
  }
}

class BidirectionalHelperState {
  trackedRouteId: RouteId | undefined
  trackedGeneration = -1
  currentRouteStepCount = 0
  activeSearch: BidirectionalRouteSearch | undefined
  stats: BidirectionalPreparedRoutingStats = {
    bidirectionalActivationCount: 0,
    bidirectionalCompletedRouteCount: 0,
    bidirectionalFastOutOfCandidatesCount: 0,
    bidirectionalForwardExpansionCount: 0,
    bidirectionalReverseExpansionCount: 0,
  }

  clear(): void {
    this.trackedRouteId = undefined
    this.trackedGeneration = -1
    this.currentRouteStepCount = 0
    this.activeSearch = undefined
  }
}

type HostSolver = PreparedPortPointRoutingSolver & {
  STALL_STEP_THRESHOLD: number
  hasPartialRipPlan(routeId: RouteId): boolean
  getRouteStartPortForBidirectional(routeId: RouteId): PortId
  usesSegmentDistanceInG(): boolean
}

function stepSolverWithBidirectionalFallback(
  solver: HostSolver,
  helper: BidirectionalHelperState,
  runNativeStep: () => void,
  hasPartialRip: (routeId: RouteId) => boolean,
): void {
  if (!stepWithBidirectionalFallback(solver, helper)) {
    runNativeStep()
    const nextRouteId = solver.state.currentRouteId
    if (
      nextRouteId !== undefined &&
      !hasPartialRip(nextRouteId) &&
      helper.trackedRouteId !== nextRouteId
    ) {
      helper.trackedRouteId = nextRouteId
      helper.trackedGeneration = solver.state.candidateBestCostGeneration
      helper.currentRouteStepCount = 1
    }
  }
}

function handleBidirectionalOnPathFound(
  solver: PreparedPortPointRoutingSolver,
  helper: BidirectionalHelperState,
  finalCandidate: Candidate,
  runNativeOnPathFound: (candidate: Candidate) => void,
): void {
  if (
    helper.activeSearch &&
    finalCandidate.portId === solver.state.goalPortId
  ) {
    helper.stats.bidirectionalCompletedRouteCount += 1
  }
  runNativeOnPathFound(finalCandidate)
  if (solver.state.currentRouteId === undefined) {
    helper.clear()
  }
}

/**
 * PreparedPortPointRoutingSolver with stall-triggered small-frontier-first
 * bidirectional rescue.
 *
 * Unidirectional A* keeps zero overhead for the first `STALL_STEP_THRESHOLD`
 * steps per route attempt. When a short hop sits inside or behind high-penalty
 * (`150` cost vs `0.05/mm`) cramped/duplicate ports or a sealed single-layer
 * pocket, expanding the smaller goal-rooted reverse frontier either bridges
 * onto the forward frontier in hundreds of steps or exhausts the unreachable
 * pocket immediately to trigger selective rerip without scanning the full board.
 */
export class BidirectionalPreparedPortPointRoutingSolver extends PreparedPortPointRoutingSolver {
  private readonly bidirectionalState = new BidirectionalHelperState()

  STALL_STEP_THRESHOLD = DEFAULT_STALL_STEP_THRESHOLD

  getBidirectionalRoutingStats(): BidirectionalPreparedRoutingStats {
    return { ...this.bidirectionalState.stats }
  }

  hasPartialRipPlan(routeId: RouteId): boolean {
    return this.partialRipRoutePlans.has(routeId)
  }

  getRouteStartPortForBidirectional(routeId: RouteId): PortId {
    return this.getRouteStartPortId(routeId)
  }

  usesSegmentDistanceInG(): boolean {
    return this.ADD_SEGMENT_DISTANCE_TO_G
  }

  override _step(): void {
    stepSolverWithBidirectionalFallback(
      this,
      this.bidirectionalState,
      () => super._step(),
      (routeId) => this.partialRipRoutePlans.has(routeId),
    )
  }

  override onOutOfCandidates(): void {
    this.bidirectionalState.clear()
    super.onOutOfCandidates()
  }

  override onPathFound(finalCandidate: Candidate): void {
    handleBidirectionalOnPathFound(
      this,
      this.bidirectionalState,
      finalCandidate,
      (candidate) => super.onPathFound(candidate),
    )
  }

  override resetRoutingStateForRerip(): void {
    this.bidirectionalState.clear()
    super.resetRoutingStateForRerip()
  }

  protected override createGreedyFinalRouteSolver(
    options: TinyHyperGraphSolverOptions,
    attempt: number,
  ): TinyHyperGraphSolver {
    if (attempt >= 0) {
      return super.createGreedyFinalRouteSolver(options, attempt)
    }
    const solver = new BidirectionalPreparedFinalRouteSolver(
      this.topology,
      this.problem,
      {
        ...options,
        MAX_ITERATIONS: Math.max(
          options.MAX_ITERATIONS ?? 50_000,
          this.MAX_ITERATIONS * 2,
        ),
      },
    )
    solver.STALL_STEP_THRESHOLD = this.STALL_STEP_THRESHOLD
    solver.remainingReripBudget =
      this.costAwareFinalReripBudget - this.state.ripCount
    return solver
  }
}

function stepWithBidirectionalFallback(
  rawSolver: PreparedPortPointRoutingSolver,
  helper: BidirectionalHelperState,
): boolean {
  const solver = rawSolver as HostSolver
  const routeId = solver.state.currentRouteId
  const hasPartialPlan =
    routeId !== undefined &&
    typeof solver.hasPartialRipPlan === "function" &&
    solver.hasPartialRipPlan(routeId)

  if (routeId === undefined || hasPartialPlan) {
    helper.clear()
    return false
  }

  const generation = solver.state.candidateBestCostGeneration
  if (
    helper.trackedRouteId !== routeId ||
    helper.trackedGeneration !== generation
  ) {
    helper.trackedRouteId = routeId
    helper.trackedGeneration = generation
    helper.currentRouteStepCount = 0
    helper.activeSearch = undefined
  }

  if (helper.currentRouteStepCount < solver.STALL_STEP_THRESHOLD) {
    helper.currentRouteStepCount += 1
    return false
  }

  if (!helper.activeSearch) {
    const initialized = initializeBidirectionalSearch(solver, helper)
    if (!initialized) {
      return true
    }
    helper.activeSearch = initialized
  }

  advanceBidirectionalSearch(solver, helper, helper.activeSearch)
  return true
}

function initializeBidirectionalSearch(
  solver: HostSolver,
  helper: BidirectionalHelperState,
): BidirectionalRouteSearch | undefined {
  const { state, topology } = solver
  const routeId = state.currentRouteId
  const netId = state.currentRouteNetId
  if (routeId === undefined || netId === undefined) {
    return undefined
  }

  const goalPortId = state.goalPortId
  const startPortId =
    typeof solver.getRouteStartPortForBidirectional === "function"
      ? solver.getRouteStartPortForBidirectional(routeId)
      : solver.problem.routeStartPort[routeId]!
  const startRegionId = solver.getStartingNextRegionId(routeId, startPortId)
  if (startRegionId === undefined) {
    return undefined
  }

  const assignedGoalNet = state.portAssignment[goalPortId]!
  if (
    solver.isPortReservedForDifferentNet(goalPortId) ||
    (assignedGoalNet !== -1 && assignedGoalNet !== netId)
  ) {
    helper.stats.bidirectionalFastOutOfCandidatesCount += 1
    state.candidateQueue.clear()
    solver.onOutOfCandidates()
    return undefined
  }

  const openItems = state.candidateQueue.toArray()
  if (openItems.length === 0) {
    helper.stats.bidirectionalFastOutOfCandidatesCount += 1
    solver.onOutOfCandidates()
    return undefined
  }

  const forwardSettledByPortId = new Map<PortId, Candidate>()
  const forwardSettledByRegionId = new Map<RegionId, Candidate[]>()
  const visitedForwardCandidates = new Set<Candidate>()

  const rootCandidate: Candidate = {
    hopId: solver.getHopId(startPortId, startRegionId),
    portId: startPortId,
    nextRegionId: startRegionId,
    f: 0,
    g: 0,
    h: 0,
  }
  recordSettledForward(
    forwardSettledByPortId,
    forwardSettledByRegionId,
    rootCandidate,
  )

  let bestJoinedCandidate: Candidate | undefined
  let bestJoinedCost = Number.POSITIVE_INFINITY
  const forwardGHeap = new HopGMinHeap()

  for (const item of openItems) {
    const itemHopId =
      item.hopId ?? solver.getHopId(item.portId, item.nextRegionId)
    forwardGHeap.push({ hopId: itemHopId, g: item.g })

    if (item.portId === goalPortId && item.g < bestJoinedCost) {
      const validated = validateCandidateToGoal(solver, item, bestJoinedCost)
      if (validated && validated.g < bestJoinedCost) {
        bestJoinedCandidate = validated
        bestJoinedCost = validated.g
      }
    }

    let cursor = item.prevCandidate
    while (cursor && !visitedForwardCandidates.has(cursor)) {
      visitedForwardCandidates.add(cursor)
      recordSettledForward(
        forwardSettledByPortId,
        forwardSettledByRegionId,
        cursor,
      )
      cursor = cursor.prevCandidate
    }
  }

  const startX = topology.portX[startPortId]!
  const startY = topology.portY[startPortId]!
  const reverseHeap = new ReverseMinHeap()
  const reverseGHeap = new HopGMinHeap()
  const reverseBestCostByHopId = new Map<HopId, number>()
  const initialGoalH =
    Math.hypot(
      topology.portX[goalPortId]! - startX,
      topology.portY[goalPortId]! - startY,
    ) * solver.DISTANCE_TO_COST

  for (const regionId of topology.incidentPortRegion[goalPortId] ?? []) {
    if (solver.isRegionReservedForDifferentNet(regionId)) continue
    const hopId = solver.getHopId(goalPortId, regionId)
    const existingBest = reverseBestCostByHopId.get(hopId)
    if (existingBest !== undefined && existingBest <= 0) continue
    reverseBestCostByHopId.set(hopId, 0)
    reverseGHeap.push({ hopId, g: 0 })
    reverseHeap.push({
      hopId,
      portId: goalPortId,
      prevRegionId: undefined,
      nextRegionId: regionId,
      g: 0,
      h: initialGoalH,
      f: initialGoalH,
      nextTowardGoal: undefined,
    })
  }

  helper.stats.bidirectionalActivationCount += 1

  if (reverseHeap.length === 0) {
    if (bestJoinedCandidate) {
      solver.onPathFound(bestJoinedCandidate)
    } else {
      helper.stats.bidirectionalFastOutOfCandidatesCount += 1
      state.candidateQueue.clear()
      solver.onOutOfCandidates()
    }
    return undefined
  }

  return {
    routeId,
    netId,
    startPortId,
    startRegionId,
    goalPortId,
    startX,
    startY,
    forwardSettledByPortId,
    forwardSettledByRegionId,
    reverseSettledByPortId: new Map(),
    reverseSettledByRegionId: new Map(),
    reverseHeap,
    forwardGHeap,
    reverseGHeap,
    reverseBestCostByHopId,
    reverseClosedHopIds: new Set(),
    bestJoinedCandidate,
    bestJoinedCost,
  }
}

function advanceBidirectionalSearch(
  solver: HostSolver,
  helper: BidirectionalHelperState,
  search: BidirectionalRouteSearch,
): void {
  const { state } = solver

  if (state.candidateQueue.length === 0 || search.reverseHeap.length === 0) {
    finishSearchWhenFrontierExhausted(solver, helper, search)
    return
  }

  const expandReverse = search.reverseHeap.length <= state.candidateQueue.length
  if (expandReverse) {
    const expanded = expandReverseStep(solver, helper, search)
    if (state.currentRouteId === undefined) return
    if (!expanded) {
      finishSearchWhenFrontierExhausted(solver, helper, search)
      return
    }
  } else {
    const expanded = expandForwardStep(solver, helper, search)
    if (state.currentRouteId === undefined) return
    if (!expanded) {
      finishSearchWhenFrontierExhausted(solver, helper, search)
      return
    }
  }

  if (search.bestJoinedCandidate) {
    const minForwardG = peekMinForwardOpenG(solver, search)
    const minReverseG = peekMinReverseOpenG(search)
    if (minForwardG + minReverseG >= search.bestJoinedCost - 1e-12) {
      solver.onPathFound(search.bestJoinedCandidate)
    }
  }
}

function peekMinForwardOpenG(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
): number {
  const { state } = solver
  while (search.forwardGHeap.length > 0) {
    const top = search.forwardGHeap.peek()!
    const isClosed = state.candidateQueue.isClosedHopId
      ? state.candidateQueue.isClosedHopId(top.hopId)
      : false
    if (isClosed || top.g > solver.getCandidateBestCost(top.hopId)) {
      search.forwardGHeap.pop()
      continue
    }
    return top.g
  }
  return Number.POSITIVE_INFINITY
}

function peekMinReverseOpenG(search: BidirectionalRouteSearch): number {
  while (search.reverseGHeap.length > 0) {
    const top = search.reverseGHeap.peek()!
    const best =
      search.reverseBestCostByHopId.get(top.hopId) ?? Number.POSITIVE_INFINITY
    if (search.reverseClosedHopIds.has(top.hopId) || top.g > best) {
      search.reverseGHeap.pop()
      continue
    }
    return top.g
  }
  return Number.POSITIVE_INFINITY
}

function finishSearchWhenFrontierExhausted(
  solver: HostSolver,
  helper: BidirectionalHelperState,
  search: BidirectionalRouteSearch,
): void {
  if (search.bestJoinedCandidate) {
    solver.onPathFound(search.bestJoinedCandidate)
    return
  }
  helper.stats.bidirectionalFastOutOfCandidatesCount += 1
  solver.state.candidateQueue.clear()
  solver.onOutOfCandidates()
}

function expandReverseStep(
  solver: HostSolver,
  helper: BidirectionalHelperState,
  search: BidirectionalRouteSearch,
): boolean {
  const { topology, problem, state } = solver

  while (search.reverseHeap.length > 0) {
    const current = search.reverseHeap.pop()!
    if (search.reverseClosedHopIds.has(current.hopId)) continue
    const bestCost =
      search.reverseBestCostByHopId.get(current.hopId) ?? Infinity
    if (current.g > bestCost) continue

    search.reverseClosedHopIds.add(current.hopId)
    helper.stats.bidirectionalReverseExpansionCount += 1

    const regionId = current.nextRegionId
    if (solver.isRegionReservedForDifferentNet(regionId)) {
      return true
    }

    recordSettledReverse(
      search.reverseSettledByPortId,
      search.reverseSettledByRegionId,
      current,
    )
    considerJoinsFromReverse(solver, search, current)

    const neighbors = topology.regionIncidentPorts[regionId] ?? []
    const scratchFromNeighbor: Candidate = {
      portId: 0,
      nextRegionId: regionId,
      g: 0,
      h: 0,
      f: 0,
    }

    for (const neighborPortId of neighbors) {
      if (neighborPortId === current.portId) continue
      if (neighborPortId === search.goalPortId) continue
      if (solver.isPortReservedForDifferentNet(neighborPortId)) continue

      const assignedNetId = state.portAssignment[neighborPortId]!
      if (assignedNetId !== -1 && assignedNetId !== search.netId) continue

      if (neighborPortId === search.startPortId) {
        if (regionId === search.startRegionId) {
          const rootForward = search.forwardSettledByPortId.get(
            search.startPortId,
          )
          if (rootForward) {
            tryUpdateJoin(solver, search, rootForward, current)
          }
        }
        continue
      }

      if (problem.portSectionMask[neighborPortId] === 0) continue

      const incident = topology.incidentPortRegion[neighborPortId]
      if (!incident) continue
      const nextRegionId = incident[0] === regionId ? incident[1] : incident[0]
      if (nextRegionId === undefined) continue
      if (solver.isRegionReservedForDifferentNet(nextRegionId)) continue

      const hopId = solver.getHopId(neighborPortId, nextRegionId)
      if (search.reverseClosedHopIds.has(hopId)) continue

      const previousBestCost =
        search.reverseBestCostByHopId.get(hopId) ?? Infinity
      if (current.g >= previousBestCost) continue

      scratchFromNeighbor.portId = neighborPortId
      const stepCost = solver.computeG(
        scratchFromNeighbor,
        current.portId,
        previousBestCost - current.g,
      )
      if (!Number.isFinite(stepCost)) continue

      const newG = current.g + stepCost
      if (!Number.isFinite(newG) || newG >= previousBestCost) continue

      const dx = topology.portX[neighborPortId]! - search.startX
      const dy = topology.portY[neighborPortId]! - search.startY
      const h = Math.hypot(dx, dy) * solver.DISTANCE_TO_COST

      search.reverseBestCostByHopId.set(hopId, newG)
      search.reverseGHeap.push({ hopId, g: newG })
      search.reverseHeap.push({
        hopId,
        portId: neighborPortId,
        prevRegionId: regionId,
        nextRegionId,
        g: newG,
        h,
        f: newG + h,
        nextTowardGoal: current,
      })
    }

    return true
  }

  return false
}

function expandForwardStep(
  solver: HostSolver,
  helper: BidirectionalHelperState,
  search: BidirectionalRouteSearch,
): boolean {
  const { topology, problem, state } = solver

  while (state.candidateQueue.length > 0) {
    const current = state.candidateQueue.dequeue()
    if (!current) return false

    if (current.portId === search.goalPortId) {
      const winner =
        search.bestJoinedCandidate && search.bestJoinedCost <= current.g
          ? search.bestJoinedCandidate
          : current
      solver.onPathFound(winner)
      return true
    }

    const currentHopId =
      current.hopId ?? solver.getHopId(current.portId, current.nextRegionId)
    if (current.g > solver.getCandidateBestCost(currentHopId)) {
      continue
    }
    if (solver.isRegionReservedForDifferentNet(current.nextRegionId)) {
      continue
    }

    helper.stats.bidirectionalForwardExpansionCount += 1
    recordSettledForward(
      search.forwardSettledByPortId,
      search.forwardSettledByRegionId,
      current,
    )
    considerJoinsFromForward(solver, search, current)

    const regionId = current.nextRegionId
    const neighbors = topology.regionIncidentPorts[regionId] ?? []
    for (const neighborPortId of neighbors) {
      if (neighborPortId === current.portId) continue
      if (solver.isPortReservedForDifferentNet(neighborPortId)) continue

      const assignedNetId = state.portAssignment[neighborPortId]!
      if (assignedNetId !== -1 && assignedNetId !== search.netId) continue

      if (neighborPortId === search.goalPortId) {
        const goalG = solver.computeG(current, search.goalPortId)
        if (!Number.isFinite(goalG)) continue

        const goalHopId = solver.getHopId(search.goalPortId, regionId)
        if (goalG < solver.getCandidateBestCost(goalHopId)) {
          const goalCandidate: Candidate = {
            hopId: goalHopId,
            prevRegionId: regionId,
            nextRegionId: regionId,
            portId: search.goalPortId,
            g: goalG,
            h: 0,
            f: goalG,
            prevCandidate: current,
          }
          solver.setCandidateBestCost(goalHopId, goalG)
          search.forwardGHeap.push({ hopId: goalHopId, g: goalG })
          state.candidateQueue.queue(goalCandidate)
          if (goalG < search.bestJoinedCost) {
            const validated = validateCandidateToGoal(
              solver,
              goalCandidate,
              search.bestJoinedCost,
            )
            if (validated && validated.g < search.bestJoinedCost) {
              search.bestJoinedCandidate = validated
              search.bestJoinedCost = validated.g
            }
          }
        }
        continue
      }

      if (problem.portSectionMask[neighborPortId] === 0) continue

      const incident = topology.incidentPortRegion[neighborPortId]
      if (!incident) continue
      const nextRegionId = incident[0] === regionId ? incident[1] : incident[0]
      if (nextRegionId === undefined) continue
      if (solver.isRegionReservedForDifferentNet(nextRegionId)) continue

      const candidateHopId = solver.getHopId(neighborPortId, nextRegionId)
      const isClosed = state.candidateQueue.isClosedHopId
        ? state.candidateQueue.isClosedHopId(candidateHopId)
        : state.candidateQueue.isClosedHop?.(neighborPortId, nextRegionId)
      if (isClosed === true) continue

      const previousBestCost = solver.getCandidateBestCost(candidateHopId)
      if (current.g >= previousBestCost) continue

      const dx =
        topology.portX[current.portId]! - topology.portX[neighborPortId]!
      const dy =
        topology.portY[current.portId]! - topology.portY[neighborPortId]!
      const segmentDistance = Math.hypot(dx, dy)
      const lowerBound =
        current.g +
        state.regionCongestionCost[regionId]! +
        (problem.portPenalty?.[neighborPortId] ?? 0) +
        (solver.usesSegmentDistanceInG()
          ? segmentDistance * solver.DISTANCE_TO_COST
          : 0)
      if (lowerBound >= previousBestCost) continue

      const g = solver.computeG(
        current,
        neighborPortId,
        previousBestCost,
        segmentDistance,
      )
      if (!Number.isFinite(g) || g >= previousBestCost) continue

      const h = solver.computeH(neighborPortId)
      solver.setCandidateBestCost(candidateHopId, g)
      search.forwardGHeap.push({ hopId: candidateHopId, g })
      state.candidateQueue.queue({
        hopId: candidateHopId,
        prevRegionId: regionId,
        nextRegionId,
        portId: neighborPortId,
        g,
        h,
        f: g + h,
        prevCandidate: current,
      })
    }

    return true
  }

  return false
}

function recordSettledForward(
  byPortId: Map<PortId, Candidate>,
  byRegionId: Map<RegionId, Candidate[]>,
  candidate: Candidate,
): void {
  const existingAtPort = byPortId.get(candidate.portId)
  if (!existingAtPort || candidate.g < existingAtPort.g) {
    byPortId.set(candidate.portId, candidate)
  }

  const inRegion = byRegionId.get(candidate.nextRegionId)
  if (!inRegion) {
    byRegionId.set(candidate.nextRegionId, [candidate])
    return
  }

  const duplicateIndex = inRegion.findIndex(
    (entry) => entry.portId === candidate.portId,
  )
  if (duplicateIndex !== -1) {
    if (candidate.g >= inRegion[duplicateIndex]!.g) return
    inRegion[duplicateIndex] = candidate
  } else {
    inRegion.push(candidate)
  }
  inRegion.sort((left, right) => left.g - right.g)
}

function recordSettledReverse(
  byPortId: Map<PortId, ReverseCandidate>,
  byRegionId: Map<RegionId, ReverseCandidate[]>,
  candidate: ReverseCandidate,
): void {
  const existingAtPort = byPortId.get(candidate.portId)
  if (!existingAtPort || candidate.g < existingAtPort.g) {
    byPortId.set(candidate.portId, candidate)
  }

  const inRegion = byRegionId.get(candidate.nextRegionId)
  if (!inRegion) {
    byRegionId.set(candidate.nextRegionId, [candidate])
    return
  }

  const duplicateIndex = inRegion.findIndex(
    (entry) => entry.portId === candidate.portId,
  )
  if (duplicateIndex !== -1) {
    if (candidate.g >= inRegion[duplicateIndex]!.g) return
    inRegion[duplicateIndex] = candidate
  } else {
    inRegion.push(candidate)
  }
  inRegion.sort((left, right) => left.g - right.g)
}

function considerJoinsFromReverse(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
  reverseCandidate: ReverseCandidate,
): void {
  const samePortForward = search.forwardSettledByPortId.get(
    reverseCandidate.portId,
  )
  if (samePortForward) {
    tryUpdateJoin(solver, search, samePortForward, reverseCandidate)
  }

  for (const forwardCandidate of search.forwardSettledByRegionId.get(
    reverseCandidate.nextRegionId,
  ) ?? []) {
    tryUpdateJoin(solver, search, forwardCandidate, reverseCandidate)
  }
}

function considerJoinsFromForward(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
  forwardCandidate: Candidate,
): void {
  const samePortReverse = search.reverseSettledByPortId.get(
    forwardCandidate.portId,
  )
  if (samePortReverse) {
    tryUpdateJoin(solver, search, forwardCandidate, samePortReverse)
  }

  for (const reverseCandidate of search.reverseSettledByRegionId.get(
    forwardCandidate.nextRegionId,
  ) ?? []) {
    tryUpdateJoin(solver, search, forwardCandidate, reverseCandidate)
  }
}

function tryUpdateJoin(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
  forwardCandidate: Candidate,
  reverseCandidate: ReverseCandidate,
): void {
  if (forwardCandidate.g + reverseCandidate.g >= search.bestJoinedCost) {
    return
  }
  const joined = buildJoinedCandidate(
    solver,
    search,
    forwardCandidate,
    reverseCandidate,
  )
  if (!joined || joined.g >= search.bestJoinedCost) return
  search.bestJoinedCandidate = joined
  search.bestJoinedCost = joined.g
}

function buildJoinedCandidate(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
  forwardCandidate: Candidate,
  reverseCandidate: ReverseCandidate,
): Candidate | undefined {
  const forwardPath: Candidate[] = []
  let fCursor: Candidate | undefined = forwardCandidate
  while (fCursor) {
    forwardPath.push(fCursor)
    fCursor = fCursor.prevCandidate
  }
  forwardPath.reverse()

  const reversePath: ReverseCandidate[] = []
  let rCursor: ReverseCandidate | undefined = reverseCandidate
  while (rCursor) {
    reversePath.push(rCursor)
    rCursor = rCursor.nextTowardGoal
  }

  const portIds = forwardPath.map((entry) => entry.portId)
  const regionIds = forwardPath.slice(0, -1).map((entry) => entry.nextRegionId)

  if (forwardCandidate.portId !== reverseCandidate.portId) {
    if (forwardCandidate.nextRegionId !== reverseCandidate.nextRegionId) {
      return undefined
    }
    regionIds.push(forwardCandidate.nextRegionId)
    portIds.push(reverseCandidate.portId)
  }

  for (let index = 1; index < reversePath.length; index++) {
    const traversedRegion = reversePath[index - 1]!.prevRegionId
    if (traversedRegion === undefined) return undefined
    regionIds.push(traversedRegion)
    portIds.push(reversePath[index]!.portId)
  }

  return replayAndValidatePortRegionChain(
    solver,
    search.startPortId,
    search.startRegionId,
    search.goalPortId,
    portIds,
    regionIds,
    search.bestJoinedCost,
  )
}

function validateCandidateToGoal(
  solver: HostSolver,
  candidateAtGoal: Candidate,
  costCeiling: number,
): Candidate | undefined {
  const { state } = solver
  const routeId = state.currentRouteId
  if (routeId === undefined) return undefined
  const startPortId =
    typeof solver.getRouteStartPortForBidirectional === "function"
      ? solver.getRouteStartPortForBidirectional(routeId)
      : solver.problem.routeStartPort[routeId]!
  const startRegionId = solver.getStartingNextRegionId(routeId, startPortId)
  if (startRegionId === undefined) return undefined

  const path: Candidate[] = []
  let cursor: Candidate | undefined = candidateAtGoal
  while (cursor) {
    path.push(cursor)
    cursor = cursor.prevCandidate
  }
  path.reverse()
  if (path.length < 2) return undefined

  const portIds = path.map((entry) => entry.portId)
  const regionIds = path.slice(0, -1).map((entry) => entry.nextRegionId)

  return replayAndValidatePortRegionChain(
    solver,
    startPortId,
    startRegionId,
    state.goalPortId,
    portIds,
    regionIds,
    costCeiling,
  )
}

function replayAndValidatePortRegionChain(
  solver: HostSolver,
  startPortId: PortId,
  startRegionId: RegionId,
  goalPortId: PortId,
  portIds: PortId[],
  regionIds: RegionId[],
  costCeiling: number,
): Candidate | undefined {
  if (
    portIds.length < 2 ||
    portIds[0] !== startPortId ||
    portIds[portIds.length - 1] !== goalPortId ||
    regionIds.length + 1 !== portIds.length ||
    regionIds[0] !== startRegionId
  ) {
    return undefined
  }

  if (new Set(portIds).size !== portIds.length) {
    return undefined
  }

  const { topology, problem, state } = solver
  const netId = state.currentRouteNetId
  if (netId === undefined) return undefined

  const startRegions = topology.incidentPortRegion[portIds[0]!]
  if (
    !startRegions?.includes(regionIds[0]!) ||
    solver.isRegionReservedForDifferentNet(regionIds[0]!)
  ) {
    return undefined
  }

  let candidate: Candidate = {
    hopId: solver.getHopId(portIds[0]!, regionIds[0]!),
    portId: portIds[0]!,
    nextRegionId: regionIds[0]!,
    g: 0,
    h: 0,
    f: 0,
  }

  for (let index = 0; index < regionIds.length; index++) {
    const regionId = regionIds[index]!
    const toPortId = portIds[index + 1]!
    const isGoal = index + 1 === portIds.length - 1

    if (!isGoal && problem.portSectionMask[toPortId] === 0) {
      return undefined
    }
    if (solver.isPortReservedForDifferentNet(toPortId)) {
      return undefined
    }
    const assigned = state.portAssignment[toPortId]!
    if (assigned !== -1 && assigned !== netId) {
      return undefined
    }
    if (solver.isRegionReservedForDifferentNet(regionId)) {
      return undefined
    }
    const incident = topology.incidentPortRegion[toPortId]
    if (!incident?.includes(regionId)) {
      return undefined
    }

    const nextG = solver.computeG(candidate, toPortId, costCeiling + 1e-9)
    if (!Number.isFinite(nextG)) {
      return undefined
    }

    const nextRegionId = regionIds[index + 1] ?? regionId
    if (!isGoal) {
      const nextIncident = topology.incidentPortRegion[toPortId]
      const expectedNext =
        nextIncident?.[0] === regionId ? nextIncident?.[1] : nextIncident?.[0]
      if (expectedNext !== nextRegionId) {
        return undefined
      }
      if (solver.isRegionReservedForDifferentNet(nextRegionId)) {
        return undefined
      }
    }

    candidate = {
      hopId: solver.getHopId(toPortId, nextRegionId),
      prevRegionId: regionId,
      nextRegionId,
      portId: toPortId,
      g: nextG,
      h: 0,
      f: nextG,
      prevCandidate: candidate,
    }
  }

  if (candidate.g >= costCeiling) {
    return undefined
  }

  return candidate
}
