import { getDifferentialPairsForPostProcessing } from "lib/utils/getDifferentialPairsForPostProcessing"
import { Pipeline9EffortCleanupSolver } from "./Pipeline9EffortCleanupSolver"
import {
  Pipeline9ExactRerouteSolver,
  type Pipeline9ExactRerouteSolverParams,
  type Pipeline9RerouteBoard,
} from "./Pipeline9ExactRerouteSolver"
import { Pipeline9TraceClearanceSolver } from "./Pipeline9TraceClearanceSolver"
import { getRepairCenter } from "./applyPipeline9RegionalB01Repairs"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { RELAXED_DRC_OPTIONS } from "lib/utils/drcPresets"
import {
  createPipeline9AutoroutingDrcEvaluator,
  type Pipeline9AutoroutingDrcEvaluator,
} from "./createPipeline9AutoroutingDrcEvaluator"
import {
  GlobalDrcForceImproveSolver,
  type GlobalDrcForceImproveSolverParams,
} from "high-density-repair03/lib"
import type { SimplifiedPcbTraces } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { NetToPointPairsSolver } from "../../solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import { LengthMatchingPostProcessingSolver } from "../../solvers/length-matching-post-processing-solver"
import { getTerminalLayerIndicesByPcbPortId } from "./getTerminalLayerIndicesByPcbPortId"
import { canonicalizePipeline9HdRoutes } from "./canonicalizePipeline9HdRoutes"
import { convertPreloadedTraceToHdRoutes } from "./convertPreloadedTraceToHdRoutes"
import { Pipeline9JointDrcRepairSolver } from "./Pipeline9JointDrcRepairSolver"
import { PowerTraceExpansionSolver } from "../AutoroutingPipeline7_MultiGraph/PowerTraceExpansionSolver"
import { getPowerTraceExpansionConnectionNames } from "../AutoroutingPipeline7_MultiGraph/getPowerTraceExpansionConnectionNames"
import { lockHdRouteTerminals } from "../AutoroutingPipeline7_MultiGraph/lock-hd-route-terminals"
import { preparePipeline7PowerTraceExpansionInput } from "../AutoroutingPipeline7_MultiGraph/prepare-pipeline7-power-trace-expansion-input"
import type { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "./AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { definePipeline9Step } from "./definePipeline9Step"
import {
  getPreloadedTraceUpdatesAfterHighDensity,
  getSrjWithMaterializedPreloadedTraces,
} from "./pipeline9PreloadedTraceUpdates"

function getRerouteContext(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
): {
  board: Pipeline9RerouteBoard
  preloadedTraces: SimplifiedPcbTraces
  evaluateDrc: Pipeline9AutoroutingDrcEvaluator
} {
  const preloadedTraces = pipeline.getUpdatedPreloadedTraces()
  const traceClearance =
    pipeline.originalSrj.minTraceToPadEdgeClearance ??
    pipeline.originalSrj.defaultObstacleMargin ??
    RELAXED_DRC_OPTIONS.traceClearance
  const viaHoleClearance =
    pipeline.originalSrj.minViaHoleEdgeToViaHoleEdgeClearance ??
    RELAXED_DRC_OPTIONS.viaClearance
  const evaluateDrc = createPipeline9AutoroutingDrcEvaluator({
    inputSrj: { ...pipeline.originalSrj, traces: preloadedTraces },
    srjWithPointPairs: pipeline.srjWithPointPairs!,
    includeBoardClearance: true,
    drcOptions: { traceClearance, viaClearance: viaHoleClearance },
  })
  return {
    preloadedTraces,
    evaluateDrc,
    board: {
      obstacles: pipeline.srj.obstacles,
      connMap: pipeline.connMap,
      layerCount: pipeline.srj.layerCount,
      allowBlindAndBuriedVias: pipeline.srj.allowBlindAndBuriedVias === true,
      bounds: pipeline.srj.bounds,
      boardEdgeClearance: pipeline.srj.minBoardEdgeClearance ?? 0,
      traceClearance,
      viaToPadClearance:
        getViaToPadClearance(pipeline.originalSrj) ?? traceClearance,
      sameNetViaSpacing: pipeline.viaHoleDiameter + viaHoleClearance,
    },
  }
}

function getPipeline9ExactRerouteParams(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
): Pipeline9ExactRerouteSolverParams {
  const hdRoutes = canonicalizePipeline9HdRoutes(
    pipeline.pipeline9JointDrcRepairSolver!.getOutput(),
  )
  if (!pipeline.hasImmutableCopper) return { isEnabled: false, hdRoutes }

  const { board, preloadedTraces, evaluateDrc } = getRerouteContext(pipeline)
  return {
    ...board,
    isEnabled: true,
    hdRoutes,
    fixedHdRoutes: preloadedTraces.flatMap((trace, index) =>
      convertPreloadedTraceToHdRoutes(
        trace,
        index,
        board.layerCount,
        pipeline.viaDiameter,
        board.connMap,
      ),
    ),
    getDrcErrorCenters: (routes) =>
      evaluateDrc(
        pipeline.getNewTracesBeforePowerExpansion(routes),
      ).errorsWithCenters.map((error) => getRepairCenter(error, pipeline.srj)),
  }
}

export const pipeline9PostProcessingSteps = [
  definePipeline9Step({
    solverName: "globalDrcForceImproveSolver",
    solverClass: GlobalDrcForceImproveSolver,
    getConstructorParams: (pipeline) => {
      const srjWithMaterializedPreloadedTraces =
        getSrjWithMaterializedPreloadedTraces(pipeline)
      return [
        {
          // repair03’s SRJ declaration predates through_obstacle route points.
          srj: srjWithMaterializedPreloadedTraces as GlobalDrcForceImproveSolverParams["srj"],
          hdRoutes: lockHdRouteTerminals({
            hdRoutes: canonicalizePipeline9HdRoutes(
              pipeline.traceWidthSolver!.getHdRoutesWithWidths(),
            ),
            connections: pipeline.netToPointPairsSolver?.newConnections ?? [],
          }),
          connMap: pipeline.connMap,
          effort: Math.min(1, pipeline.effort),
          maxIterations: 16,
          enableLargeBoardBroadFallback: false,
          enablePostSolveClearanceRelaxation: false,
          deferTraceContactGuard: true,
        },
      ]
    },
  }),
  definePipeline9Step({
    solverName: "pipeline9JointDrcRepairSolver",
    solverClass: Pipeline9JointDrcRepairSolver,
    getConstructorParams: (pipeline) => {
      const preloadedTraceUpdates =
        getPreloadedTraceUpdatesAfterHighDensity(pipeline)
      const srjWithMaterializedPreloadedTraces =
        getSrjWithMaterializedPreloadedTraces(pipeline)
      return [
        {
          srj: srjWithMaterializedPreloadedTraces,
          srjWithPointPairs: srjWithMaterializedPreloadedTraces,
          originalSrj: pipeline.originalSrj,
          newConnections: pipeline.netToPointPairsSolver?.newConnections ?? [],
          newHdRoutes: pipeline.globalDrcForceImproveSolver!.getOutput(),
          originalNewHdRoutes:
            pipeline.globalDrcForceImproveSolver!.guardedInputHdRoutes,
          updatedPreloadedTraces: preloadedTraceUpdates.updatedPreloadedTraces,
          mutatedPreloadedTraceIds: new Set(
            preloadedTraceUpdates.mutatedPreloadedTraces.map(
              (trace) => trace.pcb_trace_id,
            ),
          ),
          connMap: pipeline.connMap,
          obstacles: pipeline.srj.obstacles,
          layerCount: pipeline.srj.layerCount,
          defaultViaDiameter: pipeline.viaDiameter,
          defaultViaHoleDiameter: pipeline.viaHoleDiameter,
          effort: Math.min(1, pipeline.effort),
          colorMap: pipeline.colorMap,
        },
      ]
    },
  }),
  definePipeline9Step({
    solverName: "exactRerouteSolver",
    solverClass: Pipeline9ExactRerouteSolver,
    getConstructorParams: (pipeline) => [getPipeline9ExactRerouteParams(pipeline)],
  }),
  definePipeline9Step({
    solverName: "traceClearanceSolver",
    solverClass: Pipeline9TraceClearanceSolver,
    runOnCompletedBoard: (pipeline) => pipeline.hasTraceClearance,
    getConstructorParams: (pipeline) => {
      const completed = pipeline.highDensityRouteSolver?.completedBoardRoutes
      const routes = completed
        ? canonicalizePipeline9HdRoutes(completed)
        : pipeline.exactRerouteSolver!.getOutput()
      if (!pipeline.hasTraceClearance) return [routes]
      return [
        routes,
        {
          ...getRerouteContext(pipeline),
          srj: pipeline.srj,
          connections:
            pipeline.preloadedTraceGraphSolver?.completedBoardPlan?.branchPairs ??
            pipeline.srjWithPointPairs!.connections,
          defaultViaDiameter: pipeline.viaDiameter,
          defaultViaHoleDiameter: pipeline.viaHoleDiameter,
          getTraces: pipeline.getNewTracesBeforePowerExpansion.bind(pipeline),
        },
      ]
    },
  }),
  definePipeline9Step({
    solverName: "effortCleanupSolver",
    solverClass: Pipeline9EffortCleanupSolver,
    getConstructorParams: (pipeline) => {
      const preloadedTraces = pipeline.getUpdatedPreloadedTraces()
      const otherHdRoutes = preloadedTraces.flatMap((trace, index) =>
        convertPreloadedTraceToHdRoutes(
          trace,
          index,
          pipeline.srj.layerCount,
          pipeline.viaDiameter,
          pipeline.connMap,
        ).map((route) => ({
          ...route,
          // Both via cleanup and width refinement look up connection IDs.
          rootConnectionName: trace.connection_name,
        })),
      )
      const wireClearances = pipeline.hasTraceClearance
        ? new Map(pipeline.traceClearanceSolver!.wireClearances)
        : undefined
      if (wireClearances) {
        for (const route of otherHdRoutes) {
          const trace = preloadedTraces[route.preloadedTraceIndex]!
          if (trace.minTraceClearance && !route.isThroughObstacle) {
            wireClearances.set(route.connectionName, trace.minTraceClearance)
          }
        }
      }
      const inputSrj = { ...pipeline.originalSrj, traces: preloadedTraces }
      const hdRoutes = canonicalizePipeline9HdRoutes(
        pipeline.traceClearanceSolver!.getOutput(),
      )
      const evaluateCleanupDrc = createPipeline9AutoroutingDrcEvaluator({
        inputSrj,
        srjWithPointPairs: pipeline.srjWithPointPairs!,
        includeBoardClearance: true,
        drcOptions: {
          traceClearance:
            pipeline.originalSrj.minTraceToPadEdgeClearance ??
            pipeline.originalSrj.defaultObstacleMargin ??
            0.1,
          viaClearance:
            pipeline.originalSrj.minViaHoleEdgeToViaHoleEdgeClearance ?? 0.1,
        },
      })
      return [
        {
          effort: pipeline.effort,
          viaRemovalPasses:
            pipeline.pipeline9JointDrcRepairSolver!.stats
              .initialBoundedRegionalRepairAddedViaCount > 0
              ? 2
              : 1,
          config: {
            hdRoutes,
            preserveRouteEndpoints: true,
            obstacles: pipeline.srj.obstacles,
            connMap: pipeline.connMap,
            colorMap: pipeline.colorMap,
            outline: pipeline.srj.outline,
            defaultViaDiameter: pipeline.viaDiameter,
            layerCount: pipeline.srj.layerCount,
            minTraceToPadEdgeClearance: pipeline.srj.minTraceToPadEdgeClearance,
            minTraceToHoleEdgeClearance:
              pipeline.srj.minTraceToHoleEdgeClearance,
            minBoardEdgeClearance: pipeline.srj.minBoardEdgeClearance,
            otherHdRoutes,
            enableCrossingViaReduction: true,
            terminalLayerIndicesByPcbPortId: getTerminalLayerIndicesByPcbPortId(
              pipeline.srj.connections,
              pipeline.srj.obstacles,
              pipeline.srj.layerCount,
            ),
          },
          getCost: (
            routes: HighDensityRoute[],
          ): { vias: number; points: number } => {
            const traces = pipeline.getNewTracesBeforePowerExpansion(routes)
            return {
              vias: traces.reduce(
                (sum, trace) =>
                  sum +
                  trace.route.filter((point) => point.route_type === "via")
                    .length,
                0,
              ),
              points: traces.reduce(
                (sum, trace) => sum + trace.route.length,
                0,
              ),
            }
          },
          isValid: (routes: HighDensityRoute[]): boolean =>
            evaluateCleanupDrc(
              pipeline.getNewTracesBeforePowerExpansion(routes),
              { traceRules: pipeline.hasTraceClearance ? "include" : undefined },
            ).errors.length === 0,
          refineTraceWidths: (routes: HighDensityRoute[]): HighDensityRoute[] =>
            pipeline.traceWidthSolver!.refineWidths({
              hdRoutes: routes,
              otherHdRoutes,
              wireClearances,
            }),
        },
      ]
    },
  }),
  definePipeline9Step({
    solverName: "lengthMatchingPostProcessingSolver",
    solverClass: LengthMatchingPostProcessingSolver,
    getConstructorParams: (
      pipeline,
    ): ConstructorParameters<typeof LengthMatchingPostProcessingSolver> => {
      const netToPointPairsSolver = pipeline.netToPointPairsSolver
      if (!netToPointPairsSolver)
        throw new Error(
          "Pipeline9: length-matching post-processing requires NetToPointPairsSolver output",
        )
      let hdRoutes = pipeline.effortCleanupSolver!.getOutput()
      const gaps = pipeline.traceClearanceSolver!.wireClearances
      if (
        gaps.size &&
        (pipeline.srj.differentialPairs?.length ||
          pipeline.srj.buses?.some((bus) => bus.maxLengthSkew !== undefined))
      ) {
        // The matcher sees individual routes. Looking up the logical net here
        // would apply a single branch's clearance to its siblings.
        hdRoutes = hdRoutes.map((route) => {
          const minTraceClearance = gaps.get(route.connectionName)
          return minTraceClearance ? { ...route, minTraceClearance } : route
        })
      }
      const { differentialPairs, differentialPairLanes } =
        getDifferentialPairsForPostProcessing({
          pipelineName: "Pipeline9",
          srj: pipeline.srj,
          pointPairConnections: netToPointPairsSolver.newConnections,
          pathHopsByConnectionName:
            netToPointPairsSolver.pathHopsByConnectionName,
          hdRoutes,
        })
      return [
        {
          hdRoutes,
          differentialPairs,
          differentialPairLanes,
          buses: pipeline.srj.buses ?? [],
          connections: [
            ...pipeline.srj.connections,
            ...netToPointPairsSolver.newConnections,
          ],
          obstacles: pipeline.srj.obstacles,
          traces: pipeline.getUpdatedPreloadedTraces(),
          bounds: pipeline.srj.bounds,
          layerCount: pipeline.srj.layerCount,
          obstacleMargin: pipeline.srj.minTraceToPadEdgeClearance ?? 0.15,
        },
      ]
    },
  }),
  definePipeline9Step({
    solverName: "powerTraceExpansionSolver",
    runOnCompletedBoard: () => true,
    solverClass: PowerTraceExpansionSolver,
    getConstructorParams: (pipeline) => {
      const configuredOptions = pipeline.opts.powerTraceExpansion ?? {}
      const onlyConnectionNames =
        configuredOptions.onlyConnectionNames ??
        getPowerTraceExpansionConnectionNames(pipeline.originalSrj)
      return [
        preparePipeline7PowerTraceExpansionInput({
          originalSrj: pipeline.originalSrj,
          newlyRoutedTraces: pipeline.getNewTracesBeforePowerExpansion(),
          currentPreloadedTraces: pipeline.getUpdatedPreloadedTraces(),
          expandedConnectionNames: onlyConnectionNames,
          resolveConnectedTraceAliases: true,
        }),
        {
          allowNewVias: false,
          widenInPlaceAtSearchLimit: true,
          ...configuredOptions,
          onlyConnectionNames,
        },
      ]
    },
    onSolved: (pipeline) => {
      // Length matching and power expansion can change the final wire gap.
      if (!pipeline.hasTraceClearance) return
      const evaluate = createPipeline9AutoroutingDrcEvaluator({
        inputSrj: { ...pipeline.originalSrj, traces: [] },
        srjWithPointPairs: pipeline.srjWithPointPairs!,
        drcOptions: {
          traceClearance:
            pipeline.originalSrj.minTraceToPadEdgeClearance ??
            pipeline.originalSrj.defaultObstacleMargin,
        },
      })
      const [violation] = evaluate(pipeline.getTracesAfterPowerExpansion(), {
        traceRules: "only",
      }).errors
      if (violation) {
        pipeline.failed = true
        pipeline.error = `Could not satisfy minimum trace clearance of ${violation.minimum_clearance}mm. ${violation.message}`
      }
    },
  }),
]
