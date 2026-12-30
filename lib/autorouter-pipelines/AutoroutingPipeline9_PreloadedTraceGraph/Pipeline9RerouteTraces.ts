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
import type {
  Pipeline9ExactRerouteSolverParams,
  Pipeline9RerouteBoard,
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

/** Keep movable saved copper separate from newly routed traces at the pipeline boundary. */
export class Pipeline9RerouteTraces {
  updatedPreloadedTraces?: SimplifiedPcbTraces
  mutatedPreloadedTraces?: SimplifiedPcbTraces
  /** Rules on emitted pairs, before attaching any saved copper for repair. */
  readonly wireClearances = new Map<string, number>()
  private readonly movable: {
    trace: SimplifiedPcbTrace
    route: HighDensityRoute
  }[] = []

  constructor(
    readonly routes: HighDensityRoute[],
    private readonly context: TraceClearanceContext,
  ) {
    for (const { name, minTraceClearance } of context.connections) {
      if (minTraceClearance) this.wireClearances.set(name, minTraceClearance)
    }
  }

  finish(result: HighDensityRoute[]): void {
    const context = this.context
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
  }

  createParams(repairBoardErrors: boolean): Pipeline9ExactRerouteSolverParams {
    const context = this.context
    const initial = context.evaluateDrc(context.getTraces(this.routes))
    const violations = initial.errors.filter(
      (error) => typeof error.min_trace_clearance === "number",
    )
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

    const hdRoutes = [...this.routes, ...this.movable.map(({ route }) => route)]
    return {
      rerouteTraces: this,
      ...board,
      isEnabled: true,
      hdRoutes,
      fixedHdRoutes,
      wireClearances,
      getDrcErrorCenters: (routes) => {
        const { errorsWithCenters } = routes === hdRoutes
          ? initial
          : context.evaluateDrc([
              ...context.getTraces(routes.slice(0, this.routes.length)),
              ...this.getReplacements(context, routes),
            ])
        return errorsWithCenters.map((error) => {
          if (typeof error.min_trace_clearance !== "number") {
            return repairBoardErrors ? getRepairCenter(error, context.srj) : undefined
          }
          const center = getRepairCenter(error, context.srj)
          if (center) return { ...center, searchMargin: error.min_trace_clearance }
        })
      },
    }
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
