import type {
  Candidate,
  TinyHyperGraphProblem,
  TinyHyperGraphSolver,
  TinyHyperGraphSolverOptions,
  TinyHyperGraphTopology,
} from "tiny-hypergraph/lib/core"
import { DenseRoutingWorkspace } from "tiny-hypergraph/lib/prepared/DenseRoutingWorkspace"
import { PreparedPortPointRoutingSolver } from "tiny-hypergraph/lib/prepared/PreparedPortPointRoutingSolver"
import { PreparedRoutingGeometry } from "tiny-hypergraph/lib/prepared/PreparedRoutingGeometry"
import { SelectiveReripTinyHyperGraphSolver } from "tiny-hypergraph/lib/selective-rerip-tiny-hyper-graph-solver"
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
  forwardSettledByPortId: Map<PortId, Candidate[]>
  forwardSettledByRegionId: Map<RegionId, Candidate[]>
  reverseSettledByPortId: Map<PortId, ReverseCandidate[]>
  reverseSettledByRegionId: Map<RegionId, ReverseCandidate[]>
  reverseHeap: ReverseMinHeap
  forwardGHeap: HopGMinHeap
  reverseGHeap: HopGMinHeap
  reverseBestCostByHopId: Map<HopId, number>
  reverseClosedHopIds: Set<HopId>
  bestJoinedCandidate: Candidate | undefined
  bestJoinedCost: number
  remainingPostMeetingExpansions: number | undefined
  totalPostMeetingExpansions: number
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

// Matches graphScale === 2 (the 4M base iteration budget tier: 250k..375k ports)
// in TinyHypergraphPortPointPathingSolver. Larger 8M-budget full-board graphs
// keep native PreparedPortPointRoutingSolver behavior and error diagnostics.
export const DEFAULT_MIN_AUTO_ACTIVATION_PORT_COUNT = 250_000
export const DEFAULT_MAX_AUTO_ACTIVATION_PORT_COUNT = 375_000
const DEFAULT_STALL_STEP_THRESHOLD = 2_048
const DEFAULT_POST_MEETING_EXPANSION_BUDGET = 1_024
const MAX_TOTAL_POST_MEETING_EXPANSIONS = 2_048

export const shouldAutoActivateBidirectionalPreparedRouting = (
  portCount: number,
  minPortCount = DEFAULT_MIN_AUTO_ACTIVATION_PORT_COUNT,
  maxPortCount = DEFAULT_MAX_AUTO_ACTIVATION_PORT_COUNT,
): boolean => portCount >= minPortCount && portCount < maxPortCount

class BidirectionalPreparedFinalRouteSolver extends SelectiveReripTinyHyperGraphSolver {
  private readonly workspace: DenseRoutingWorkspace
  private readonly innerHelper = new BidirectionalHelperState()
  remainingReripBudget = 0
  MIN_AUTO_ACTIVATION_PORT_COUNT = 0
  MAX_AUTO_ACTIVATION_PORT_COUNT = Number.POSITIVE_INFINITY
  STALL_STEP_THRESHOLD = DEFAULT_STALL_STEP_THRESHOLD
  POST_MEETING_EXPANSION_BUDGET = DEFAULT_POST_MEETING_EXPANSION_BUDGET

  constructor(
    topology: TinyHyperGraphTopology,
    problem: TinyHyperGraphProblem,
    options: TinyHyperGraphSolverOptions,
    geometry: PreparedRoutingGeometry,
  ) {
    super(topology, problem, options)
    this.workspace = new DenseRoutingWorkspace(geometry)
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
    if (
      !shouldAutoActivateBidirectionalPreparedRouting(
        this.topology.portCount,
        this.MIN_AUTO_ACTIVATION_PORT_COUNT,
        this.MAX_AUTO_ACTIVATION_PORT_COUNT,
      )
    ) {
      this.runNativePreparedStep()
      return
    }
    stepSolverWithBidirectionalFallback(
      this,
      this.innerHelper,
      () => this.runNativePreparedStep(),
      (routeId) => this.partialRipRoutePlans.has(routeId),
    )
  }

  private runNativePreparedStep(): void {
    const routeId = this.state.currentRouteId
    if (
      (routeId !== undefined && this.partialRipRoutePlans.has(routeId)) ||
      !this.workspace.step(this)
    ) {
      super._step()
    }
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
    if (!this.innerHelper.activeSearch) {
      super.onPathFound(finalCandidate)
      return
    }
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

type HostSolver = SelectiveReripTinyHyperGraphSolver & {
  STALL_STEP_THRESHOLD: number
  POST_MEETING_EXPANSION_BUDGET: number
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
  solver: SelectiveReripTinyHyperGraphSolver,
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
 * bidirectional rescue on 4M-budget graphs (`250_000 <= portCount < 375_000`).
 *
 * Outside `[MIN_AUTO_ACTIVATION_PORT_COUNT, MAX_AUTO_ACTIVATION_PORT_COUNT)`,
 * `_step()`, `onPathFound()`, and `createGreedyFinalRouteSolver()` delegate
 * directly to native `PreparedPortPointRoutingSolver` to preserve exact
 * iteration and tie-break parity. Within the 4M-budget tier (or when
 * configured explicitly in tests), expanding the smaller goal-rooted reverse
 * frontier after `STALL_STEP_THRESHOLD` steps rescues boxed-in high-penalty
 * hops and sealed single-layer pockets without full-board floods.
 */
export class BidirectionalPreparedPortPointRoutingSolver extends PreparedPortPointRoutingSolver {
  private readonly bidirectionalState = new BidirectionalHelperState()
  private finalRouteGeometry?: PreparedRoutingGeometry

  MIN_AUTO_ACTIVATION_PORT_COUNT = DEFAULT_MIN_AUTO_ACTIVATION_PORT_COUNT
  MAX_AUTO_ACTIVATION_PORT_COUNT = DEFAULT_MAX_AUTO_ACTIVATION_PORT_COUNT
  STALL_STEP_THRESHOLD = DEFAULT_STALL_STEP_THRESHOLD
  POST_MEETING_EXPANSION_BUDGET = DEFAULT_POST_MEETING_EXPANSION_BUDGET

  private isBidirectionalAutoActivated(): boolean {
    return shouldAutoActivateBidirectionalPreparedRouting(
      this.topology.portCount,
      this.MIN_AUTO_ACTIVATION_PORT_COUNT,
      this.MAX_AUTO_ACTIVATION_PORT_COUNT,
    )
  }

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
    if (!this.isBidirectionalAutoActivated()) {
      super._step()
      return
    }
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
    if (!this.bidirectionalState.activeSearch) {
      super.onPathFound(finalCandidate)
      return
    }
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
    if (attempt >= 0 || !this.isBidirectionalAutoActivated()) {
      return super.createGreedyFinalRouteSolver(options, attempt)
    }
    this.finalRouteGeometry ??= new PreparedRoutingGeometry(this.topology)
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
      this.finalRouteGeometry,
    )
    solver.STALL_STEP_THRESHOLD = this.STALL_STEP_THRESHOLD
    solver.POST_MEETING_EXPANSION_BUDGET = this.POST_MEETING_EXPANSION_BUDGET
    solver.remainingReripBudget =
      this.costAwareFinalReripBudget - this.state.ripCount
    return solver
  }
}

function stepWithBidirectionalFallback(
  solver: HostSolver,
  helper: BidirectionalHelperState,
): boolean {
  const routeId = solver.state.currentRouteId
  const hasPartialPlan =
    routeId !== undefined && solver.hasPartialRipPlan(routeId)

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
  const startPortId = solver.getRouteStartPortForBidirectional(routeId)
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

  const forwardSettledByPortId = new Map<PortId, Candidate[]>()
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
  recordSettledEntry(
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

    let cursor: Candidate | undefined
    if (item.portId === goalPortId) {
      if (item.g < bestJoinedCost) {
        const validated = validateCandidateToGoal(solver, item, bestJoinedCost)
        if (validated && validated.g < bestJoinedCost) {
          bestJoinedCandidate = validated
          bestJoinedCost = validated.g
        }
      }
      cursor = item.prevCandidate
    } else {
      // Open-frontier candidates already hold valid costs to boundary ports
      // (such as 150-penalty pads) where the reverse search may meet them.
      cursor = item
    }

    while (cursor && !visitedForwardCandidates.has(cursor)) {
      visitedForwardCandidates.add(cursor)
      recordSettledEntry(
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

  const remainingPostMeetingExpansions = bestJoinedCandidate
    ? Math.min(
        solver.POST_MEETING_EXPANSION_BUDGET,
        MAX_TOTAL_POST_MEETING_EXPANSIONS,
      )
    : undefined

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
    remainingPostMeetingExpansions,
    totalPostMeetingExpansions: 0,
  }
}

function refreshPostMeetingBudget(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
): void {
  const remainingCap = Math.max(
    0,
    MAX_TOTAL_POST_MEETING_EXPANSIONS - search.totalPostMeetingExpansions,
  )
  search.remainingPostMeetingExpansions = Math.min(
    solver.POST_MEETING_EXPANSION_BUDGET,
    remainingCap,
  )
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
    search.totalPostMeetingExpansions += 1
    search.remainingPostMeetingExpansions =
      (search.remainingPostMeetingExpansions ?? 1) - 1
    const minForwardG = peekMinForwardOpenG(solver, search)
    const minReverseG = peekMinReverseOpenG(search)
    if (
      minForwardG + minReverseG >= search.bestJoinedCost - 1e-12 ||
      (search.remainingPostMeetingExpansions ?? 0) <= 0
    ) {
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

    recordSettledEntry(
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
          for (const rootForward of search.forwardSettledByPortId.get(
            search.startPortId,
          ) ?? []) {
            if (rootForward.g + current.g >= search.bestJoinedCost) break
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
    recordSettledEntry(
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
              refreshPostMeetingBudget(solver, search)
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

type SettledEntry = {
  portId: PortId
  nextRegionId: RegionId
  g: number
}

function insertSortedByG<T extends SettledEntry>(
  list: T[],
  candidate: T,
): void {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (list[mid]!.g <= candidate.g) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  list.splice(lo, 0, candidate)
}

function recordSettledByKey<T extends SettledEntry>(
  map: Map<number, T[]>,
  key: number,
  candidate: T,
  sameEntry: (existing: T, candidate: T) => boolean,
): void {
  const entries = map.get(key)
  if (!entries) {
    map.set(key, [candidate])
    return
  }

  const existingIndex = entries.findIndex((entry) =>
    sameEntry(entry, candidate),
  )
  if (existingIndex !== -1) {
    if (candidate.g >= entries[existingIndex]!.g) return
    entries.splice(existingIndex, 1)
  }
  insertSortedByG(entries, candidate)
}

function recordSettledEntry<T extends SettledEntry>(
  byPortId: Map<PortId, T[]>,
  byRegionId: Map<RegionId, T[]>,
  candidate: T,
): void {
  recordSettledByKey(
    byPortId,
    candidate.portId,
    candidate,
    (left, right) => left.nextRegionId === right.nextRegionId,
  )
  recordSettledByKey(
    byRegionId,
    candidate.nextRegionId,
    candidate,
    (left, right) => left.portId === right.portId,
  )
}

function considerJoinsFromReverse(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
  reverseCandidate: ReverseCandidate,
): void {
  for (const forwardCandidate of search.forwardSettledByPortId.get(
    reverseCandidate.portId,
  ) ?? []) {
    if (forwardCandidate.g + reverseCandidate.g >= search.bestJoinedCost) break
    tryUpdateJoin(solver, search, forwardCandidate, reverseCandidate)
  }

  for (const forwardCandidate of search.forwardSettledByRegionId.get(
    reverseCandidate.nextRegionId,
  ) ?? []) {
    if (forwardCandidate.g + reverseCandidate.g >= search.bestJoinedCost) break
    tryUpdateJoin(solver, search, forwardCandidate, reverseCandidate)
  }
}

function considerJoinsFromForward(
  solver: HostSolver,
  search: BidirectionalRouteSearch,
  forwardCandidate: Candidate,
): void {
  for (const reverseCandidate of search.reverseSettledByPortId.get(
    forwardCandidate.portId,
  ) ?? []) {
    if (forwardCandidate.g + reverseCandidate.g >= search.bestJoinedCost) break
    tryUpdateJoin(solver, search, forwardCandidate, reverseCandidate)
  }

  for (const reverseCandidate of search.reverseSettledByRegionId.get(
    forwardCandidate.nextRegionId,
  ) ?? []) {
    if (forwardCandidate.g + reverseCandidate.g >= search.bestJoinedCost) break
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
  refreshPostMeetingBudget(solver, search)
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
  const startPortId = solver.getRouteStartPortForBidirectional(routeId)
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
