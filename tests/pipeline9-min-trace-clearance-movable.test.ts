import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import type {
  SimpleRouteConnection,
  SimpleRouteJson,
  SimplifiedPcbTrace,
} from "lib/types"
import { minimumWireGap } from "./fixtures/minimumWireGap"

function route(
  input: SimpleRouteJson,
  expectedRepairs: number,
): SimplifiedPcbTrace[] {
  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()
  expect(solver.error).toBeFalsy()
  const repair = solver.traceClearanceSolver!
  expect(repair.solved).toBe(true)
  expect(repair.stats.acceptedAttemptCount).toBe(expectedRepairs)
  if (expectedRepairs === 0) {
    expect(repair.activeSubSolver).toBeUndefined()
    expect(repair.getOutput()).toBe(solver.exactRerouteSolver!.getOutput())
  }
  return solver.getOutputSimpleRouteJson().traces!
}

function savedHv(
  from: string,
  to: string,
  points: [number, number][],
): SimplifiedPcbTrace {
  return {
    type: "pcb_trace",
    pcb_trace_id: from + "_" + to,
    connection_name: "hv",
    connectsTo: [from, to],
    isFixed: true,
    route: points.map(([x, y]) => ({
      route_type: "wire", x, y, layer: "top", width: 0.2,
    })),
  }
}

test("Pipeline 9 repairs only the affected regions of fresh and saved branches", () => {
  const connection = (
    name: string,
    x: number,
    y: number,
  ): SimpleRouteConnection => ({
    name,
    pointsToConnect: [
      { x: -x, y, layer: "top", pointId: name + "_a" },
      { x, y, layer: "top", pointId: name + "_b" },
    ],
  })
  const hv = connection("hv", 1, 0)
  const branch = {
    name: "branch",
    pointsToConnect: [
      hv.pointsToConnect[1]!,
      { x: 3, y: 0, layer: "top", pointId: "hv_c" },
    ],
  }
  const signal = connection("signal", 5, 0.4)
  const controls = [connection("a", 1, 2), connection("b", 1, 2.5)]
  const board: SimpleRouteJson = {
    minTraceWidth: 0.2,
    minTraceToPadEdgeClearance: 0.1,
    layerCount: 1,
    bounds: { minX: -7, minY: -4, maxX: 7, maxY: 4 },
    obstacles: [],
    connections: [hv, signal, ...controls],
  }
  const baseline = new Map(route(board, 0).map((t) => [t.connection_name, t]))
  expect(minimumWireGap(baseline.get("hv")!, baseline.get("signal")!)).toBeCloseTo(0.2)
  expect(minimumWireGap(baseline.get("a")!, baseline.get("b")!)).toBeCloseTo(0.3)

  // A-B and B-C share a pin and have no written path or source IDs.
  const protectedHv = { ...hv, minTraceClearance: 0.5 }
  const pairs = new NetToPointPairsSolver(
    { ...board, connections: [protectedHv, branch] },
    {},
    new ConnectivityMap({}),
  )
  pairs.solve()
  expect(pairs.newConnections).toHaveLength(2)
  const gaps = pairs.newConnections.map((pair) => [
    ...pair.pointsToConnect.map((p) => p.pointId).sort(),
    pair.minTraceClearance,
  ])
  expect(gaps).toContainEqual(["hv_a", "hv_b", 0.5])
  expect(gaps).toContainEqual(["hv_b", "hv_c", undefined])

  const fresh = route(
    {
      ...board,
      connections: [{ ...protectedHv, path: ["hv_a", "hv_b"] }, signal, ...controls],
    },
    1,
  )
  const fixed = [
    savedHv("j", "hv_a", [[0, 0], [-1, 0]]),
    savedHv("j", "hv_b", [[0, 0], [1, 0]]),
    savedHv("hv_b", "hv_c", [[1, 0], [3, 0]]),
  ]
  const saved = route(
    {
      ...board,
      connections: [signal, protectedHv, branch, ...controls],
      traces: [...fixed, ...[signal, ...controls].map((c) => baseline.get(c.name)!)],
    },
    1,
  )
  const savedHvWires = saved.filter((t) => t.isFixed)
  expect(savedHvWires.map((t) => t.route)).toEqual(fixed.map((t) => t.route))
  expect(savedHvWires.map((t) => t.minTraceClearance)).toEqual([0.5, 0.5, undefined])
  expect(saved.find((t) => t.connection_name === "signal")!.__replaces_pcb_trace_id)
    .toBe(baseline.get("signal")!.pcb_trace_id)

  for (const traces of [fresh, saved]) {
    const neighbor = traces.find((t) => t.connection_name === "signal")!
    const protectedWires = traces.filter((t) => t.minTraceClearance === 0.5)
    expect(protectedWires).toHaveLength(traces === fresh ? 1 : 2)
    for (const wire of protectedWires) {
      expect(minimumWireGap(wire, neighbor)).toBeGreaterThanOrEqual(0.5 - 1e-6)
    }
    for (const { name } of controls) {
      const control = traces.find((t) => t.connection_name === name)!
      expect(control.route).toEqual(baseline.get(name)!.route)
    }
  }

  // Widening a repaired power trace must preserve the gap to fixed copper.
  const locked = {
    ...savedHv("hv_a", "hv_b", [
      [-1, 0],
      [1, 0],
    ]),
    minTraceClearance: 0.5,
  }
  const expanded = route(
    {
      ...board,
      connections: [{ ...signal, nominalTraceWidth: 0.4 }],
      traces: [locked, baseline.get("signal")!],
    },
    1,
  )
  const power = expanded.find((t) => t.connection_name === "signal")!
  expect(
    power.route.some((p) => p.route_type === "wire" && p.width === 0.4),
  ).toBe(true)
  expect(minimumWireGap(locked, power)).toBeGreaterThanOrEqual(0.5 - 1e-6)

  // A single saved wire approaches the signal twice. A window centered at
  // either end cannot reach the other, so both local repairs must be kept.
  const bent = savedHv("hv_a", "hv_b", [
    [-3.5, 0], [-2.5, 0], [-1.5, -1], [1.5, -1], [2.5, 0], [3.5, 0],
  ])
  const repaired = route(
    {
      ...board,
      connections: [{ ...connection("hv", 3.5, 0), minTraceClearance: 0.5 }, signal],
      traces: [bent, baseline.get("signal")!],
    },
    2,
  )
  const detour = repaired.find((t) => t.connection_name === "signal")!
  expect(minimumWireGap(bent, detour)).toBeGreaterThanOrEqual(0.5 - 1e-6)
})
