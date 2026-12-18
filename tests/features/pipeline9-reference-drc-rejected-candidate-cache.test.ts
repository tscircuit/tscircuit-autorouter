import { expect, test } from "bun:test"
import type { DrcEvaluator } from "high-density-repair03/lib"
import { Pipeline9JointDrcRepairSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9JointDrcRepairSolver"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"
import { issue3130Input } from "../fixtures/issue3130-via-pad-clearance"

test("reference DRC reuses a rejected proposal's original without confusing mutated geometry", (): void => {
  const srj = structuredClone(issue3130Input)
  const routes: HighDensityRoute[] = [0.95, 0.97].map(
    (x, index): HighDensityRoute => {
      const y = index * 3
      return {
        connectionName: `escape_${index}`,
        rootConnectionName: `escape_${index}`,
        traceThickness: 0.1,
        viaDiameter: 0.6,
        route: [
          { x: 2, y, z: 0, pcb_port_id: `start_${index}` },
          { x, y, z: 0 },
          { x, y, z: 1 },
          { x: 2, y: y + 1, z: 1, pcb_port_id: `end_${index}` },
        ],
        vias: [{ x, y }],
      }
    },
  )
  const params: ConstructorParameters<typeof Pipeline9JointDrcRepairSolver>[0] =
    {
      srj,
      originalSrj: srj,
      srjWithPointPairs: srj,
      newConnections: srj.connections,
      newHdRoutes: routes,
      updatedPreloadedTraces: [],
      mutatedPreloadedTraceIds: new Set(),
      connMap: getConnectivityMapFromSimpleRouteJson(srj),
      obstacles: srj.obstacles,
      layerCount: srj.layerCount,
      defaultViaDiameter: 0.6,
      defaultViaHoleDiameter: 0.3,
      effort: 1,
      colorMap: {},
    }
  const solver = new Pipeline9JointDrcRepairSolver(params)
  const reference = solver as unknown as {
    cachedReferenceDrcEvaluator: DrcEvaluator
    referenceDrcValidationCount: number
  }
  const evaluate = (
    candidate: HighDensityRoute[],
    evaluator: DrcEvaluator = reference.cachedReferenceDrcEvaluator,
  ): Array<Record<string, unknown>> => {
    const result = evaluator({
      traces: [],
      routes: candidate,
      hdRoutes: candidate,
    })
    return Array.isArray(result) ? result : result.errors
  }
  const original = evaluate(routes)
  expect(original).toHaveLength(2)
  const proposal = structuredClone(routes)
  for (const route of proposal) {
    const x = route.vias[0]!.x
    route.vias[0]!.x = 1.1
    for (const point of route.route) {
      if (point.x === x) point.x = 1.1
    }
  }
  expect(evaluate(proposal)).toHaveLength(0)
  const cleanProposal = structuredClone(proposal)
  const validationsBeforeReturn = reference.referenceDrcValidationCount
  expect(evaluate(routes)).toEqual(original)
  expect(reference.referenceDrcValidationCount).toBe(validationsBeforeReturn)

  // A reused array with changed geometry still requires the complete checker.
  proposal[0]!.vias[0]!.x = 0.96
  for (const point of proposal[0]!.route) {
    if (point.x === 1.1) point.x = 0.96
  }
  const changed = evaluate(proposal)
  expect(changed).toHaveLength(1)
  expect(changed[0]).toMatchObject({
    type: "pcb_pad_pad_clearance_error",
    pcb_trace_id: "escape_0_0",
    minimum_clearance: 0.2,
  })
  expect(reference.referenceDrcValidationCount).toBe(
    validationsBeforeReturn + 1,
  )
  expect(evaluate(cleanProposal)).toHaveLength(0)
  expect(reference.referenceDrcValidationCount).toBe(
    validationsBeforeReturn + 1,
  )
  // Three distinct geometries evict the oldest, bounding retained board data.
  expect(evaluate(routes)).toEqual(original)
  expect(reference.referenceDrcValidationCount).toBe(
    validationsBeforeReturn + 2,
  )

  const guardedSrj = structuredClone(srj)
  guardedSrj.obstacles.push({
    type: "rect",
    obstacleId: "connector_mechanism",
    center: { x: 1.55, y: 0.5 },
    width: 0.1,
    height: 0.1,
    layers: ["bottom"],
    connectedTo: [],
  })
  const guardedSolver = new Pipeline9JointDrcRepairSolver({
    ...params,
    srj: guardedSrj,
    originalSrj: guardedSrj,
    srjWithPointPairs: guardedSrj,
    obstacles: guardedSrj.obstacles,
    connMap: getConnectivityMapFromSimpleRouteJson(guardedSrj),
  })
  const guardedReference = guardedSolver as unknown as typeof reference
  const guarded = guardedReference.cachedReferenceDrcEvaluator
  const beforeContinuation = evaluate(routes, guarded)
  expect(beforeContinuation).toHaveLength(2)
  guardedSolver.initialBoundedRegionalRepairSolver!.solved = true
  expect(evaluate(routes, guarded)).toEqual(beforeContinuation)
  const fixedOnly = evaluate(cleanProposal, guarded)
  expect(fixedOnly.length).toBeGreaterThan(0)
  expect(
    fixedOnly.every((error): boolean => error.drc_source === "fixed_copper"),
  ).toBe(true)
  const fullyClear = structuredClone(cleanProposal)
  fullyClear[0]!.route.splice(3, 0, { x: 2, y: 0, z: 1 })
  expect(evaluate(fullyClear, guarded)).toEqual([])

  // Continuation rechecks nonzero scores; validated zero remains reusable.

  expect(evaluate(cleanProposal)).toHaveLength(0)
  expect(evaluate(proposal)).toEqual(changed)
  const validationsBeforeContinuation = reference.referenceDrcValidationCount
  solver.initialBoundedRegionalRepairSolver!.solved = true
  expect(evaluate(proposal)).toEqual(changed)
  expect(reference.referenceDrcValidationCount).toBe(
    validationsBeforeContinuation + 1,
  )
  expect(evaluate(cleanProposal)).toHaveLength(0)
  expect(reference.referenceDrcValidationCount).toBe(
    validationsBeforeContinuation + 1,
  )
})
