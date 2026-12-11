import type { CapacityMeshNode, CapacityMeshNodeId } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"
import type { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "./AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { createViaSiteSampler } from "./createViaSiteSampler"
import { cutNodesAlongFixedCopper } from "./cutNodesAlongFixedCopper"
import { getNoViaLayerNodes } from "./getNoViaLayerNodes"
import { PIPELINE9_MAX_ITERATIONS_PER_EFFORT } from "./pipeline9IterationBudget"
import { splitNodesAlongFixedCopper } from "./splitNodesAlongFixedCopper"

/** Each one re-plans and re-routes the board. */
const MAX_FAILED_NODE_REPLANS = 8

/** One re-plan, recorded in the pipeline's stats. */
export type FailedNodeReplan = {
  capacityMeshNodeId: CapacityMeshNodeId
  /** The high-density error that triggered it. */
  error: string | null
}

export type FailedNodeReplanResult =
  | { replanned: true }
  /** `error` is what the pipeline reports for the failure. */
  | { replanned: false; error: string | null }

type FailedNodeReplanParams = {
  /** The node whose routing failed, when a single node stopped the solver. */
  failedNode: NodeWithPortPoints | undefined
  /** The high-density solver's error. */
  error: string | null
}

/**
 * Detailed routing can prove that a node cannot carry what the plan put in
 * it: neither the node solver nor the regional solver finds a route clear
 * of immutable copper. Take that out of the mesh and plan again instead of
 * failing the board. A node the plan changes layer in is cut down to its
 * real via sites. A multi-layer piece cut along immutable copper that fails
 * without a layer change is joined back into the node it was cut from: the
 * piece has no room for a via, and the whole node does, for instance where
 * the net's own saved copper already holds one. Any other node that fails
 * without a layer change is closed on the layers its planned crossings ran
 * on.
 *
 * This is planning feedback, not a fallback: the failure is a fact about
 * the mesh, the next plan runs on a mesh without the failed part, so the
 * same plan cannot repeat, and at most `MAX_FAILED_NODE_REPLANS` re-plans
 * run. Each one is recorded in the pipeline's stats, and once re-planning
 * stops the reported error says how many re-plans ran and why it stopped.
 * Only a board with fixed traces re-plans; otherwise the error stands.
 */
export function replanAroundFailedNode(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
  { failedNode, error }: FailedNodeReplanParams,
): FailedNodeReplanResult {
  if (!pipeline.hasImmutableCopper) {
    return { replanned: false, error }
  }
  const capacityNode = pipeline.capacityNodes?.find(
    (node) => node.capacityMeshNodeId === failedNode?.capacityMeshNodeId,
  )
  const portPointPairs = failedNode?.portPointsInPairs ?? []
  const changesLayer =
    capacityNode !== undefined &&
    capacityNode.availableZ.length >= 2 &&
    portPointPairs.some(([entry, exit]) => entry.z !== exit.z)
  const stopReason = getReplanStopReason(pipeline, {
    failedNode,
    capacityNode,
    changesLayer,
  })
  if (!failedNode || !capacityNode || stopReason !== undefined) {
    return {
      replanned: false,
      error: `${error} (failed-node re-planning stopped after ${pipeline.failedNodeReplans.length} re-plans: ${stopReason})`,
    }
  }
  pipeline.failedNodeReplans.push({
    capacityMeshNodeId: failedNode.capacityMeshNodeId,
    error,
  })
  pipeline.stats.failedNodeReplanCount = pipeline.failedNodeReplans.length
  pipeline.stats.failedNodeReplans = pipeline.failedNodeReplans.map(
    (replan) => ({ ...replan }),
  )
  // The planning stages run again from here. Give them the budget of a
  // fresh pass, so the outer cap does not cut the second plan short.
  pipeline.MAX_ITERATIONS =
    pipeline.iterations + PIPELINE9_MAX_ITERATIONS_PER_EFFORT * pipeline.effort
  pipeline.activeSubSolver = null
  // The next plan keeps every route of this one that the new mesh allows.
  pipeline.portPointPlanSeed = pipeline.portPointPathingSolver?.getPlanSeed()
  pipeline.portPointPathingSolver = undefined
  pipeline.currentPipelineStepIndex = pipeline.pipelineDef.findIndex(
    (step) => step.solverName === "edgeSolver",
  )
  const uncutNode = capacityNode._uncutNode
  if (!changesLayer && uncutNode && capacityNode.availableZ.length >= 2) {
    pipeline.capacityNodes = [
      ...pipeline.capacityNodes!.filter(
        (node) => node._uncutNode !== uncutNode,
      ),
      { ...uncutNode, _isRejoinedCut: true },
    ]
    return { replanned: true }
  }
  if (!changesLayer) {
    const failedZ = new Set(
      portPointPairs.flatMap(([entry, exit]) => [entry.z, exit.z]),
    )
    pipeline.capacityNodes = pipeline.capacityNodes!.flatMap((node) =>
      node === capacityNode
        ? getNoViaLayerNodes({
            node,
            layers: node.availableZ.filter((z) => !failedZ.has(z)),
          })
        : [node],
    )
    return { replanned: true }
  }
  cutFailedViaNodeToViaSites(pipeline, { capacityNode })
  return { replanned: true }
}

/** Why the failure cannot be planned around, or undefined when it can. */
function getReplanStopReason(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
  {
    failedNode,
    capacityNode,
    changesLayer,
  }: {
    failedNode: NodeWithPortPoints | undefined
    capacityNode: CapacityMeshNode | undefined
    changesLayer: boolean
  },
): string | undefined {
  if (!failedNode) return "the failure is not tied to a single node"
  if (!capacityNode) {
    return `node "${failedNode.capacityMeshNodeId}" is not in the capacity mesh`
  }
  if (pipeline.failedNodeReplans.length >= MAX_FAILED_NODE_REPLANS) {
    return `the limit of ${MAX_FAILED_NODE_REPLANS} re-plans is reached`
  }
  // A node that holds a terminal cannot be closed.
  if (!changesLayer && capacityNode._containsTarget) {
    return `node "${failedNode.capacityMeshNodeId}" holds a terminal`
  }
  return undefined
}

/**
 * Find the node's via sites exactly, thin strips included, and close
 * everything else in it to layer changes.
 */
function cutFailedViaNodeToViaSites(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
  { capacityNode }: { capacityNode: CapacityMeshNode },
): void {
  const sampleViaSites = createViaSiteSampler({
    srj: pipeline.srj,
    connMap: pipeline.connMap,
    viaDiameter: pipeline.viaDiameter,
  })
  const pieces = splitNodesAlongFixedCopper({
    nodes: [capacityNode],
    sampleNode: sampleViaSites,
    minPieceSize: pipeline.viaDiameter / 2,
    allowBands: true,
  })
  const refinedPieces = pieces.flatMap((piece) =>
    pieces.length > 1 &&
    sampleViaSites(piece)?.isClearOfCopper.some(Boolean) !== false
      ? [piece]
      : getNoViaLayerNodes({ node: piece, layers: piece.availableZ }),
  )
  const cut = cutNodesAlongFixedCopper({
    nodes: pipeline.capacityNodes!.flatMap((node) =>
      node === capacityNode ? refinedPieces : [node],
    ),
    srj: pipeline.srj,
    connMap: pipeline.connMap,
    traceWidth: pipeline.minTraceWidth,
    viaDiameter: pipeline.viaDiameter,
  })
  pipeline.capacityNodes = cut.nodes
  pipeline.nodeIdsBlockedByFixedCopper = cut.blockedNodeIds
}
