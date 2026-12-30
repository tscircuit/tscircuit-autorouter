import { BaseSolver } from "lib/solvers/BaseSolver"
import type {
  SimpleRouteConnection,
  SimpleRouteJson,
  SimplifiedPcbTrace,
  SimplifiedPcbTraces,
} from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import { convertSimplifiedPcbTraceToHighDensityRoute } from "lib/utils/convertSimplifiedPcbTraceToHighDensityRoute"
import { getRepairCenter } from "./applyPipeline9RegionalB01Repairs"
import { convertPreloadedTraceToHdRoutes } from "./convertPreloadedTraceToHdRoutes"
import type { Pipeline9AutoroutingDrcEvaluator } from "./createPipeline9AutoroutingDrcEvaluator"
import {
  Pipeline9ExactRerouteSolver,
  type Pipeline9RerouteBoard,
} from "./Pipeline9ExactRerouteSolver"

type TraceClearanceContext = {
  board: Pipeline9RerouteBoard
  srj: SimpleRouteJson
  connections: SimpleRouteConnection[]
  preloadedTraces: SimplifiedPcbTraces
  defaultViaDiameter: number
  defaultViaHoleDiameter: number
  getTraces: (routes: HighDensityRoute[]) => SimplifiedPcbTraces
  evaluateDrc: Pipeline9AutoroutingDrcEvaluator
}

/** Repair only regions where two wires violate a per-trace clearance. */
export class Pipeline9TraceClearanceSolver extends BaseSolver {
  declare activeSubSolver?: Pipeline9ExactRerouteSolver
  updatedPreloadedTraces?: SimplifiedPcbTraces
  mutatedPreloadedTraces?: SimplifiedPcbTraces
  /** Rules on emitted pairs, before attaching any saved copper for repair. */
  readonly wireClearances = new Map<string, number>()
  private readonly movable: {
    trace: SimplifiedPcbTrace
    route: HighDensityRoute
  }[] = []

  constructor(
    private routes: HighDensityRoute[],
    private readonly context?: TraceClearanceContext,
  ) {
    super()
    this.stats = { initialViolationCount: 0, acceptedAttemptCount: 0 }
    if (context) {
      for (const { name, minTraceClearance } of context.connections) {
        if (minTraceClearance) this.wireClearances.set(name, minTraceClearance)
      }
    }
  }

  override getSolverName(): string {
    return "Pipeline9TraceClearanceSolver"
  }

  getOutput(): HighDensityRoute[] {
    return this.routes
  }

  override _step(): void {
    const context = this.context
    if (!context) {
      this.solved = true
      return
    }
    if (!this.activeSubSolver) {
      const { errors } = context.evaluateDrc(context.getTraces(this.routes), {
        traceRules: "only",
      })
      this.stats.initialViolationCount = errors.length
      if (!errors.length) {
        this.solved = true
        return
      }
      this.activeSubSolver = this.createRepair(context, errors)
      this.MAX_ITERATIONS = this.activeSubSolver.MAX_ITERATIONS + 1
      return
    }

    const repair = this.activeSubSolver
    repair.step()
    if (repair.failed) {
      this.failed = true
      this.error = repair.error
      return
    }
    if (!repair.solved) return
    Object.assign(this.stats, repair.stats)
    const result = repair.getOutput()
    const replacements = this.getReplacements(context, result)
    if (replacements.length) {
      const byId = new Map(
        replacements.map((trace) => [trace.pcb_trace_id, trace]),
      )
      this.updatedPreloadedTraces = context.preloadedTraces.map(
        (trace) => byId.get(trace.pcb_trace_id) ?? trace,
      )
      this.mutatedPreloadedTraces = this.updatedPreloadedTraces.filter(
        (trace) => trace.__replaces_pcb_trace_id !== undefined,
      )
    }
    this.routes = result.slice(0, this.routes.length)
    this.solved = true
  }

  private createRepair(
    context: TraceClearanceContext,
    violations: Record<string, unknown>[],
  ): Pipeline9ExactRerouteSolver {
    const { board, preloadedTraces, defaultViaDiameter } = context
    const affected = new Set<string>()
    for (const { pcb_trace_ids } of violations) {
      if (!Array.isArray(pcb_trace_ids) || pcb_trace_ids.length !== 2) {
        throw new Error("Trace clearance violation is missing the affected pair")
      }
      for (const id of pcb_trace_ids) affected.add(id)
    }

    const wireClearances = new Map(this.wireClearances)
    const fixedHdRoutes: HighDensityRoute[] = []
    for (const [index, trace] of preloadedTraces.entries()) {
      // Only an affected, movable wire with two anchored ends can be rerouted.
      if (
        affected.has(trace.pcb_trace_id) &&
        !trace.isFixed &&
        trace.connectsTo?.length === 2 &&
        trace.route.every((point) => point.route_type === "wire")
      ) {
        const route = convertSimplifiedPcbTraceToHighDensityRoute(trace, {
          layerCount: board.layerCount,
          defaultViaDiameter,
          defaultTraceThickness: context.srj.minTraceWidth,
          rootConnectionName: trace.connection_name,
        })
        this.movable.push({ trace, route })
        if (trace.minTraceClearance) {
          wireClearances.set(route.connectionName, trace.minTraceClearance)
        }
        continue
      }
      const fixed = convertPreloadedTraceToHdRoutes(
        trace,
        index,
        board.layerCount,
        defaultViaDiameter,
        board.connMap,
      )
      fixedHdRoutes.push(...fixed)
      if (trace.minTraceClearance) {
        for (const route of fixed) {
          wireClearances.set(route.connectionName, trace.minTraceClearance)
        }
      }
    }

    return new Pipeline9ExactRerouteSolver({
      ...board,
      isEnabled: true,
      hdRoutes: [...this.routes, ...this.movable.map(({ route }) => route)],
      fixedHdRoutes,
      wireClearances,
      getDrcErrorCenters: (routes) => {
        const traces = context.getTraces(routes.slice(0, this.routes.length))
        traces.push(...this.getReplacements(context, routes))
        // All board errors count against a candidate, but only wire-rule
        // violations supply targets to this phase.
        const { errors } = context.evaluateDrc(traces, { traceRules: "include" })
        return errors.map((error) => {
          if (typeof error.min_trace_clearance !== "number") return
          const center = getRepairCenter(error, context.srj)
          if (center) return { ...center, searchMargin: error.min_trace_clearance }
        })
      },
    })
  }

  private getReplacements(
    context: TraceClearanceContext,
    routes: HighDensityRoute[],
  ): SimplifiedPcbTraces {
    const { layerCount, obstacles, connMap } = context.board
    return this.movable.flatMap(({ trace, route }, index) => {
      const candidate = routes[this.routes.length + index]!
      if (candidate === route) return []
      return [{
        ...trace,
        __replaces_pcb_trace_id: trace.pcb_trace_id,
        route: convertHdRouteToSimplifiedRoute(candidate, layerCount, {
          defaultViaHoleDiameter: context.defaultViaHoleDiameter,
          obstacles,
          connMap,
        }),
      }]
    })
  }
}
