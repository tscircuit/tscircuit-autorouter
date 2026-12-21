import { SolverRuntime } from "@tscircuit/solver-utils/runtime/node"
import { RegionDistancePreparationSolver } from "tiny-hypergraph/lib/prepared/RegionDistancePreparationSolver"
import "../autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensityBatchSolver"
import "../solvers/HighDensityRepairSolver/Pipeline4HighDensityRepairSampleSolver"
import "../autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensityForceImproveSampleSolver"

// tiny-hypergraph can resolve a separate instance of solver-utils.
SolverRuntime.registerSolver(RegionDistancePreparationSolver)
SolverRuntime.listen()
