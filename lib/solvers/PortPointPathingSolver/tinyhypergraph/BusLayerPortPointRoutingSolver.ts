import {
  type TinyHyperGraphSolver,
  type TinyHyperGraphSolverOptions,
} from "tiny-hypergraph/lib/index"
import { SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments } from "tiny-hypergraph/lib/prepared/SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments"

type AllowedLayers = ReadonlyMap<string, ReadonlySet<number>>

// Prepared dense routing reads reservation arrays directly. Use the native
// search, which consults the reservation predicate on each expansion.
export class BusLayerPortPointRoutingSolver extends SelectiveReripTinyHyperGraphSolverWithStableInitialAssignments {
  constructor(
    topology: TinyHyperGraphSolver["topology"],
    problem: TinyHyperGraphSolver["problem"],
    options: TinyHyperGraphSolverOptions,
    private readonly allowedLayers: AllowedLayers,
  ) {
    super(topology, problem, options)
    this.applyLayerConstraints(this)
  }

  private applyLayerConstraints(solver: TinyHyperGraphSolver): void {
    const restrictions = solver.problem.routeMetadata?.map((route) =>
      typeof route.connectionId === "string"
        ? this.allowedLayers.get(route.connectionId)
        : undefined,
    )
    const isReserved = solver.isPortReservedForDifferentNet.bind(solver)
    solver.isPortReservedForDifferentNet = (portId): boolean => {
      const routeId = solver.state.currentRouteId
      const layers = routeId == null ? undefined : restrictions?.[routeId]
      return (
        (layers !== undefined && !layers.has(solver.topology.portZ[portId]!)) ||
        isReserved(portId)
      )
    }
  }

  protected override createGreedyFinalRouteSolver(
    options: TinyHyperGraphSolverOptions,
    attempt: number,
  ): TinyHyperGraphSolver {
    const solver = super.createGreedyFinalRouteSolver(options, attempt)
    this.applyLayerConstraints(solver)
    return solver
  }
}
