import type { PortPointPlanSeed } from "../tinyhypergraph/PortPointPlanSeed"
import type {
  Candidate,
  Connection,
  HyperGraph,
  Region,
  RegionPort,
  RegionPortAssignment,
  SolvedRoute,
} from "@tscircuit/hypergraph"

import type {
  CapacityMeshNode,
  CapacityMeshNodeId,
  SimpleRouteConnection,
  NetId,
} from "lib/types"
import type { PreloadedTracePortAssignment } from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"

export type RawPort = {
  portId: string
  x: number
  y: number
  z: number
  distToCentermostPortOnZ: number
  cramped?: boolean
  regions: RegionHg[]
  tinyHypergraphPortPenalty?: number
  _preloadedFixedNetIds?: string[]
  _preloadedCopperNetIds?: NetId[]
  _preloadedTracePortAssignments?: PreloadedTracePortAssignment[]
}

export type RegionPortHg = Omit<RegionPort, "d" | "port"> & {
  d: RawPort
}

export type RegionHg = Omit<Region, "d" | "assignments" | "ports"> & {
  d: CapacityMeshNode
  assignments?: RegionPortAssignmentHg[]
  ports: RegionPortHg[]
}

export type HyperGraphHg = Omit<HyperGraph, "ports" | "regions"> & {
  ports: RegionPortHg[]
  regions: RegionHg[]
}

export type ConnectionHg = Omit<Connection, "startRegion" | "endRegion"> & {
  startRegion: RegionHg
  endRegion: RegionHg
  simpleRouteConnection?: SimpleRouteConnection
}

export type ConnectionHgWithNetId = ConnectionHg & {
  mutuallyConnectedNetworkId: string
}

export type ConnectionHgWithSimpleRouteConnection = ConnectionHgWithNetId & {
  simpleRouteConnection: SimpleRouteConnection
}

export type CandidateHg = Omit<
  Candidate,
  "port" | "parent" | "lastPort" | "lastRegion" | "nextRegion"
> & {
  port: RegionPortHg
  parent?: CandidateHg
  lastPort?: RegionPortHg
  lastRegion?: RegionHg
  nextRegion?: RegionHg
  ripRequired: boolean
}

export type SolvedRoutesHg = Omit<SolvedRoute, "path" | "connection"> & {
  path: CandidateHg[]
  connection: ConnectionHg
}

export type RegionPortAssignmentHg = Omit<
  RegionPortAssignment,
  "regionPort1" | "regionPort2" | "region" | "connection" | "solvedRoute"
> & {
  regionPort1: RegionPortHg
  regionPort2: RegionPortHg
  region: RegionHg
  connection: ConnectionHg
  solvedRoute: SolvedRoutesHg
}

export type RegionId = CapacityMeshNodeId
export type RegionMemoryPfMap = Map<RegionId, number>
export type RegionRipCountMap = Map<RegionId, number>

export interface HgPortPointPathingSolverParams {
  graph: HyperGraphHg
  connections: ConnectionHgWithNetId[]
  colorMap?: Record<string, string>
  inputSolvedRoutes?: SolvedRoutesHg[]
  layerCount: number
  effort: number
  preserveTerminalPcbPortIds?: boolean
  minViaPadDiameter?: number
  /** An earlier plan on the same mesh; its routes that still fit are kept. */
  planSeed?: PortPointPlanSeed
  flags: {
    FORCE_CENTER_FIRST: boolean
    RIPPING_ENABLED: boolean
    USE_SELECTIVE_RERIP_ROUTING?: boolean
    /** Preserve native routing with dense cost tables and SolverRuntime geometry preparation. */
    USE_PREPARED_PORT_POINT_ROUTING?: boolean
    /** Force or disable stall-triggered bidirectional prepared routing; defaults to 4M-budget auto-activation. */
    USE_BIDIRECTIONAL_PREPARED_PORT_POINT_ROUTING?: boolean
    /** Count preloaded assignments when applying partial-rip scale bounds. */
    USE_PARTIAL_RIP_ROUTING_WITH_PRELOADED_TRACES?: boolean
    /**
     * Give the global search one base budget per 64 routes until it has a
     * first complete assignment, instead of one budget in total.
     */
    SCALE_SOLVE_GRAPH_BUDGET_WITH_ROUTE_COUNT?: boolean
  }
  weights: {
    /** Seed used for deterministic shuffling in rip-selection ordering. */
    SHUFFLE_SEED: number
    /** Multiplier for center-offset penalty in heuristic h (larger = prefer centermost ports). */
    CENTER_OFFSET_DIST_PENALTY_FACTOR: number
    /** Center-offset amount ignored before penalty starts in heuristic h. */
    CENTER_OFFSET_FOCUS_SHIFT: number
    /** A* greediness factor: f = g + GREEDY_MULTIPLIER * h. */
    GREEDY_MULTIPLIER: number
    /** Scales exact Pf-delta step cost in g (higher = stronger congestion avoidance). */
    NODE_PF_FACTOR: number
    /** Flat added cost when transition changes layer (z differs). */
    LAYER_CHANGE_COST: number
    /** Cost associated with ripping a region due to Pf threshold. */
    RIPPING_PF_COST: number
    /** Maximum cap applied to Pf-derived costs to avoid explosive scores. */
    NODE_PF_MAX_PENALTY: number
    /** Scales memory-Pf contribution in heuristic h (bias away from historically bad regions). */
    MEMORY_PF_FACTOR: number
    /** Base geometric transition multiplier used by auxiliary step penalties. */
    BASE_CANDIDATE_COST: number
    /** Soft board-score guard for candidate filtering; more negative allows riskier paths. */
    MIN_ALLOWED_BOARD_SCORE: number
    /** Per-connection candidate queue cap (0 means use default queue size). */
    MAX_ITERATIONS_PER_PATH: number
    /** Distance threshold where heuristic is suppressed to encourage initial exploration. */
    RANDOM_WALK_DISTANCE: number
    /** Initial region Pf threshold for ripping decisions. */
    START_RIPPING_PF_THRESHOLD: number
    /** Final region Pf threshold as region rip-count approaches its cap. */
    END_RIPPING_PF_THRESHOLD: number
    /** Global limit for total rip operations in one solve run. */
    MAX_RIPS: number
    /** Fraction of extra random rips added when ripping is triggered. */
    RANDOM_RIP_FRACTION: number
    /** Multiplier for straight-line deviation penalty in heuristic h. */
    STRAIGHT_LINE_DEVIATION_PENALTY_FACTOR: number
  }
  opts?: {
    regionMemoryPfMap?: RegionMemoryPfMap
  }
}
