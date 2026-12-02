import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { SegmentPortPoint } from "lib/solvers/AvailableSegmentPointSolver/AvailableSegmentPointSolver"
import type { InputNodeWithPortPoints } from "lib/solvers/PortPointPathingSolver/PortPointPathingSolver"
import { buildHyperGraph } from "lib/solvers/PortPointPathingSolver/hgportpointpathingsolver"
import { TinyHypergraphPortPointPathingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/TinyHypergraphPortPointPathingSolver"
import type { CapacityMeshNode, SimpleRouteConnection } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"

const DEFAULT_PATHING_WEIGHTS = {
  SHUFFLE_SEED: 0,
  MEMORY_PF_FACTOR: 4,
  CENTER_OFFSET_DIST_PENALTY_FACTOR: 0,
  CENTER_OFFSET_FOCUS_SHIFT: 0,
  NODE_PF_FACTOR: 0,
  LAYER_CHANGE_COST: 0,
  RIPPING_PF_COST: 0,
  NODE_PF_MAX_PENALTY: 100,
  BASE_CANDIDATE_COST: 0.6,
  MAX_ITERATIONS_PER_PATH: 0,
  RANDOM_WALK_DISTANCE: 0,
  START_RIPPING_PF_THRESHOLD: 0.3,
  END_RIPPING_PF_THRESHOLD: 1,
  MAX_RIPS: 1000,
  RANDOM_RIP_FRACTION: 0.3,
  STRAIGHT_LINE_DEVIATION_PENALTY_FACTOR: 4,
  GREEDY_MULTIPLIER: 0.7,
  MIN_ALLOWED_BOARD_SCORE: -10000,
}

type MeshNodeSpec = readonly [
  id: string,
  cx: number,
  cy: number,
  width: number,
  height: number,
  availableZ: readonly number[],
]

type SharedEdgePortSpec = readonly [
  edgePrefix: string,
  x: number,
  y: number,
  firstNodeId: string,
  secondNodeId: string,
  layers: readonly number[],
]

const buildMeshNodeFromSpec = (spec: MeshNodeSpec): CapacityMeshNode => {
  const [capacityMeshNodeId, x, y, width, height, availableZ] = spec
  return {
    capacityMeshNodeId,
    center: { x, y },
    width,
    height,
    layer: `z${availableZ.join(",")}`,
    availableZ: [...availableZ],
  }
}

const createLayerPortsOnSharedEdge = (
  spec: SharedEdgePortSpec,
): SegmentPortPoint[] => {
  const [edgePrefix, x, y, firstNodeId, secondNodeId, layers] = spec
  return layers.map(
    (z): SegmentPortPoint => ({
      segmentPortPointId: `${edgePrefix}_z${z}`,
      x,
      y,
      availableZ: [z],
      nodeIds: [firstNodeId, secondNodeId],
      edgeId: edgePrefix,
      connectionName: null,
      distToCentermostPortOnZ: 0,
      cramped: false,
    }),
  )
}

const BREAKOUT_MESH_NODE_SPECS: readonly MeshNodeSpec[] = [
  ["west_inner2_sink", -0.46, 0.4, 0.8, 2.6, [2]],
  ["breakout_narrow_120um", 0, 0, 0.12, 1.8, [0, 1, 2, 3]],
  ["corridor_narrow_200um", 0.16, 0, 0.2, 1.8, [0, 1, 2, 3]],
  ["east_inner2_source", 0.66, -0.4, 0.8, 0.7, [2]],
  ["east_top_approach", 3.01, 0.45, 5.5, 0.8, [0]],
  ["via_landing_500um", 6.01, 0.3, 0.5, 0.5, [0, 1, 2, 3]],
  ["east_inner2_rise", 6.01, 0.725, 0.5, 0.35, [2]],
  ["north_inner2_return", 3.1, 1.3, 6.32, 0.8, [2]],
]

const BREAKOUT_SHARED_PORT_SPECS: readonly SharedEdgePortSpec[] = [
  [
    "west_to_breakout_north",
    -0.06,
    0.3,
    "west_inner2_sink",
    "breakout_narrow_120um",
    [2],
  ],
  [
    "west_to_breakout_south",
    -0.06,
    -0.4,
    "west_inner2_sink",
    "breakout_narrow_120um",
    [2],
  ],
  [
    "breakout_to_corridor_north",
    0.06,
    0.3,
    "breakout_narrow_120um",
    "corridor_narrow_200um",
    [0, 1],
  ],
  [
    "breakout_to_corridor_south",
    0.06,
    -0.4,
    "breakout_narrow_120um",
    "corridor_narrow_200um",
    [2, 3],
  ],
  [
    "corridor_to_east_source",
    0.26,
    -0.4,
    "corridor_narrow_200um",
    "east_inner2_source",
    [2],
  ],
  [
    "corridor_to_east_top",
    0.26,
    0.3,
    "corridor_narrow_200um",
    "east_top_approach",
    [0],
  ],
  [
    "east_top_to_via_landing",
    5.76,
    0.3,
    "east_top_approach",
    "via_landing_500um",
    [0],
  ],
  [
    "via_landing_to_east_rise",
    6.01,
    0.55,
    "via_landing_500um",
    "east_inner2_rise",
    [2],
  ],
  [
    "east_rise_to_north_return",
    6.01,
    0.9,
    "east_inner2_rise",
    "north_inner2_return",
    [2],
  ],
  [
    "north_return_to_west_sink",
    -0.06,
    1.3,
    "north_inner2_return",
    "west_inner2_sink",
    [2],
  ],
]

const createBreakoutSolver = (
  minViaPadDiameter: number,
): {
  solver: TinyHypergraphPortPointPathingSolver
  knownNodeIds: Set<string>
} => {
  // Strictly non-overlapping axis-aligned cells ensure unambiguous endpoint
  // region selection while isolating north z0 escape from south z2 transit.
  const capacityMeshNodes = BREAKOUT_MESH_NODE_SPECS.map(buildMeshNodeFromSpec)
  const segmentPortPoints = BREAKOUT_SHARED_PORT_SPECS.flatMap(
    createLayerPortsOnSharedEdge,
  )
  const simpleRouteJsonConnections: SimpleRouteConnection[] = [
    {
      name: "lcd_escape_net",
      pointsToConnect: [
        { x: 0, y: 0.3, layer: "top" },
        { x: -0.46, y: 0.5, layer: "inner2" },
      ],
    },
    {
      name: "inner2_transit_net",
      pointsToConnect: [
        { x: 0.66, y: -0.4, layer: "inner2" },
        { x: -0.46, y: -0.4, layer: "inner2" },
      ],
    },
  ]
  const connectivityMap = new ConnectivityMap({})
  connectivityMap.addConnections([
    ["lcd_escape_net", "net_lcd_escape"],
    ["inner2_transit_net", "net_inner2_transit"],
  ])

  const { graph, connections } = buildHyperGraph({
    capacityMeshNodes,
    segmentPortPoints,
    layerCount: 4,
    connectivityMap,
    simpleRouteJsonConnections,
  })
  const solver = new TinyHypergraphPortPointPathingSolver({
    graph,
    connections,
    layerCount: 4,
    effort: 1,
    minViaPadDiameter,
    flags: {
      FORCE_CENTER_FIRST: true,
      RIPPING_ENABLED: true,
      USE_SELECTIVE_RERIP_ROUTING: true,
      USE_PREPARED_PORT_POINT_ROUTING: true,
    },
    weights: DEFAULT_PATHING_WEIGHTS,
  })
  return {
    solver,
    knownNodeIds: new Set(
      capacityMeshNodes.map((node) => node.capacityMeshNodeId),
    ),
  }
}

const assertCanonicalInputPortNodeIds = (
  inputNodes: readonly InputNodeWithPortPoints[],
  knownNodeIds: ReadonlySet<string>,
): void => {
  for (const inputNode of inputNodes) {
    for (const portPoint of inputNode.portPoints) {
      expect(knownNodeIds.has(portPoint.connectionNodeIds[0])).toBe(true)
      expect(knownNodeIds.has(portPoint.connectionNodeIds[1])).toBe(true)
    }
  }
}

const countValidatedLayerTransitions = (
  nodesWithPortPoints: readonly NodeWithPortPoints[],
  minViaPadDiameter: number,
): number => {
  let transitionCount = 0
  for (const node of nodesWithPortPoints) {
    const minDimension = Math.min(node.width, node.height)
    for (const [firstPort, secondPort] of node.portPointsInPairs ?? []) {
      if (firstPort.z === secondPort.z) continue
      transitionCount += 1
      expect(minDimension).toBeGreaterThanOrEqual(minViaPadDiameter)
      expect(node.capacityMeshNodeId).toBe("via_landing_500um")
    }
  }
  return transitionCount
}

test("TinyHypergraphPortPointPathingSolver routes layer transitions outside sub-via multi-layer corridors while preserving multi-layer pass-through", (): void => {
  const minViaPadDiameter = 0.45
  const { solver, knownNodeIds } = createBreakoutSolver(minViaPadDiameter)
  solver.solve()

  expect(solver.error).toBeNull()
  expect(solver.failed).toBe(false)
  expect(solver.solved).toBe(true)

  const output = solver.getOutput()
  const outputNodeIds = output.nodesWithPortPoints.map(
    (node) => node.capacityMeshNodeId,
  )
  expect(new Set(outputNodeIds).size).toBe(outputNodeIds.length)
  assertCanonicalInputPortNodeIds(output.inputNodeWithPortPoints, knownNodeIds)
  expect(
    countValidatedLayerTransitions(
      output.nodesWithPortPoints,
      minViaPadDiameter,
    ),
  ).toBe(1)

  const sharedCorridorNode = output.nodesWithPortPoints.find(
    (node) => node.capacityMeshNodeId === "corridor_narrow_200um",
  )
  expect(sharedCorridorNode).toBeDefined()
  const corridorLayers = new Set(
    (sharedCorridorNode?.portPointsInPairs ?? []).map(
      ([firstPort]) => firstPort.z,
    ),
  )
  expect(corridorLayers.has(0)).toBe(true)
  expect(corridorLayers.has(2)).toBe(true)
})
