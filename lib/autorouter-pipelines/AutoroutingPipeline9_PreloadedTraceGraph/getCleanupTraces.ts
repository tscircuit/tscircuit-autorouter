import type { SimplifiedPcbTraces } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { convertHdRoutesToSimplifiedPcbTraces } from "lib/utils/convertHdRoutesToSimplifiedPcbTraces"
import { assignUniquePcbTraceIdsToNewTraces } from "./assignUniquePcbTraceIdsToNewTraces"
import { canonicalizePipeline9HdRoutes } from "./canonicalizePipeline9HdRoutes"
import type { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "./AutoroutingPipelineSolver9_PreloadedTraceGraph"

export function getCleanupTraces(
  routes: HighDensityRoute[],
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
): SimplifiedPcbTraces {
  return assignUniquePcbTraceIdsToNewTraces(
    convertHdRoutesToSimplifiedPcbTraces({
      connections: pipeline.netToPointPairsSolver!.newConnections,
      originalConnections: pipeline.originalSrj.connections,
      hdRoutes: canonicalizePipeline9HdRoutes(routes),
      layerCount: pipeline.srj.layerCount,
      obstacles: pipeline.srj.obstacles,
      defaultViaHoleDiameter: pipeline.viaHoleDiameter,
      connMap: pipeline.connMap,
    }),
    pipeline.originalSrj.traces ?? [],
  )
}
