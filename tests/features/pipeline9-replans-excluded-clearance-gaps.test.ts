import { expect, test } from "bun:test"
import { distance } from "@tscircuit/math-utils"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type { ClearanceGap } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/ClearanceGapIndex"
import type { PortPointId } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/findConflictingGaps"
import type { PreloadedTraceGraphSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/PreloadedTraceGraphSolver"
import { assertDefined } from "lib/solvers/PortPointPathingSolver/hgportpointpathingsolver/assertDefined"
import type { SimpleRouteJson } from "lib/types"

type GapPlan = {
  mesh: PreloadedTraceGraphSolver
  offered: Set<PortPointId>
  netByAssignedPortId: Map<PortPointId, string>
}

function captureGapPlan(
  pipeline: AutoroutingPipelineSolver9_PreloadedTraceGraph,
): GapPlan {
  const pathing = pipeline.portPointPathingSolver!
  const [{ graph }] = pathing.getConstructorParams()
  const { nodesWithPortPoints } = pathing.getOutput()
  const netByAssignedPortId = new Map<PortPointId, string>()
  for (const { portPoints } of nodesWithPortPoints) {
    for (const portPoint of portPoints) {
      if (!portPoint.portPointId) continue
      const connectionName =
        portPoint.rootConnectionName ?? portPoint.connectionName
      netByAssignedPortId.set(
        portPoint.portPointId,
        pipeline.connMap.getNetConnectedToId(connectionName) ?? connectionName,
      )
    }
  }
  return {
    mesh: pipeline.preloadedTraceGraphSolver!,
    offered: new Set(graph.ports.map(({ d }) => d.portId)),
    netByAssignedPortId,
  }
}

test("iCEPi keeps rejected crossings out of later path searches after the mesh rebuilds", () => {
  const fixture = new URL(
    "../fixtures/assets/icepi-native-ddr-gap-ports.srj.json.gz",
    import.meta.url,
  )
  const { inputSrj }: { inputSrj: SimpleRouteJson } = JSON.parse(
    gunzipSync(new Uint8Array(readFileSync(fixture))).toString("utf8"),
  )
  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    inputSrj,
    { cacheProvider: null },
  )
  const plans: GapPlan[] = []
  while (
    !pipeline.failed &&
    !pipeline.solved &&
    pipeline.getCurrentPhase() !== "uniformPortDistributionSolver"
  ) {
    const stage = pipeline.activeSubSolver
    if (stage) {
      stage.solve()
      if (stage === pipeline.portPointPathingSolver) {
        plans.push(captureGapPlan(pipeline))
      }
    }
    pipeline.step()
  }
  expect(pipeline.getCurrentPhase()).toBe("uniformPortDistributionSolver")
  const [first, retry] = plans
  assertDefined(first, "Expected the initial iCEPi path search")
  assertDefined(retry, "Expected a second iCEPi path search")
  // The first plan also needs a via site the mesh cannot hold, so the retry
  // runs on a rebuilt mesh.
  expect(retry.mesh).not.toBe(first.mesh)

  // Two nets clash when the farthest pair of positions in their gaps is still
  // closer than a trace width plus clearance.
  const centerSpacing =
    inputSrj.minTraceWidth + inputSrj.minTraceToPadEdgeClearance!
  const firstCrossings = [...first.netByAssignedPortId].flatMap(([id, net]) => {
    const gap = first.mesh.clearanceGapsByPortId.get(id)
    return gap ? [{ gap, net }] : []
  })
  const clashes = firstCrossings.flatMap((a, index) =>
    firstCrossings
      .slice(index + 1)
      .filter(
        (b) =>
          b.gap.z === a.gap.z &&
          b.net !== a.net &&
          Math.max(
            distance(a.gap.start, b.gap.start),
            distance(a.gap.start, b.gap.end),
            distance(a.gap.end, b.gap.start),
            distance(a.gap.end, b.gap.end),
          ) < centerSpacing,
      )
      .map((b) => [a.gap, b.gap]),
  )
  expect(clashes.length).toBeGreaterThan(0)

  // Locate crossings by position: the rebuilt mesh numbers them afresh.
  const findPortId = (plan: GapPlan, gap: ClearanceGap) => {
    const matches = [...plan.mesh.clearanceGapsByPortId].filter(
      ([, candidate]) =>
        candidate.z === gap.z &&
        Math.min(
          distance(candidate.start, gap.start) +
            distance(candidate.end, gap.end),
          distance(candidate.start, gap.end) +
            distance(candidate.end, gap.start),
        ) < 1e-6,
    )
    expect(matches.length).toBeLessThanOrEqual(1)
    return matches[0]?.[0]
  }
  for (const plan of plans.slice(1)) {
    for (const pair of clashes) {
      const offeredIds = pair
        .map((gap) => findPortId(plan, gap))
        .filter((id) => id !== undefined && plan.offered.has(id))
      expect(offeredIds.length).toBeLessThan(2)
    }
  }
})
