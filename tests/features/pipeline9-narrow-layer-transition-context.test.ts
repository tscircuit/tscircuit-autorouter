import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline9HighDensitySolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensitySolver"
import type {
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"

class RegionalContextProbe extends Pipeline9HighDensitySolver {
  startRepair(node: NodeWithPortPoints): void {
    this.activeNode = node
    this.finishRegularSolverFailure("coincident foreign layer handoffs")
    if (!this.activeFallbackSolver) {
      throw new Error("Expected a physical regional routing problem")
    }
  }
}

test("a layer transition narrower than its barrel retains neighboring external anchors", (): void => {
  // The coarse graph puts a layer handoff at the same cell boundary. A
  // 0.35mm barrel cannot fit inside this 0.325mm cell. The connected cells
  // provide the physical working area; their outer anchors must stay fixed.
  const ports: PortPoint[] = [3, 1, 2, 0].map((z, index) => ({
    x: 0.1625,
    y: 0,
    z,
    connectionName: index < 2 ? "a" : "b",
    portPointId: `boundary-${index}`,
  }))
  const target: NodeWithPortPoints = {
    capacityMeshNodeId: "narrow",
    center: { x: 0, y: 0.15 },
    width: 0.325,
    height: 0.65,
    availableZ: [0, 1, 2, 3],
    portPoints: ports,
    portPointsInPairs: [
      [ports[0]!, ports[1]!],
      [ports[2]!, ports[3]!],
    ],
  }
  const anchors: PortPoint[] = [
    { ...ports[0]!, x: 0.3125, y: -0.175, portPointId: "outer-a3" },
    { ...ports[1]!, x: 0.4625, portPointId: "outer-a1" },
    { ...ports[2]!, x: 0.4625, portPointId: "outer-b2" },
    { ...ports[3]!, x: 0.3125, y: 0.175, portPointId: "outer-b0" },
  ]
  const neighbors: NodeWithPortPoints[] = ports.map((point, index) => ({
    capacityMeshNodeId: `neighbor-${index}`,
    center: { x: 0.3125, y: 0 },
    width: 0.3,
    height: 0.35,
    availableZ: [point.z],
    portPoints: [point, anchors[index]!],
    portPointsInPairs: [[point, anchors[index]!]],
  }))
  const fixed: PreloadedHighDensityRoute[] = [
    {
      connectionName: "fixed",
      isFixed: true,
      preloadedTraceIndex: 0,
      preloadedRouteIndex: 0,
      traceThickness: 0.08,
      viaDiameter: 0.35,
      route: [
        { x: -3, y: -3, z: 0 },
        { x: -2, y: -3, z: 0 },
      ],
      vias: [],
    },
  ]
  const original = structuredClone(fixed)
  const solver = new RegionalContextProbe({
    nodePortPoints: [...neighbors, target],
    fixedHdRoutes: fixed,
    connMap: new ConnectivityMap({ a: ["a"], b: ["b"], fixed: ["fixed"] }),
    obstacles: [],
    layerCount: 4,
    viaDiameter: 0.35,
    viaHoleDiameter: 0.15,
    traceWidth: 0.08,
    obstacleMargin: 0.1,
    effort: 1,
    includeBoardObstacles: true,
  })
  solver.startRepair(target)
  expect(solver.activeFallbackSolver).not.toBeNull()
  const regionalPorts =
    solver.activeFallbackSolver!.params.nodeWithPortPoints.portPoints
  for (const anchor of anchors)
    expect(regionalPorts).toContainEqual(
      expect.objectContaining({ x: anchor.x, y: anchor.y, z: anchor.z }),
    )
  expect(regionalPorts).toHaveLength(4)
  expect(
    solver.activeFallbackSolver!.params.nodeWithPortPoints.width,
  ).toBeCloseTo(0.625 + 0.14)
  expect(
    solver.activeFallbackSolver!.params.reservedTerminals?.some((point) =>
      ports.some((port) => point.portPointId === port.portPointId),
    ),
  ).toBeFalse()
  expect(fixed).toEqual(original)
  expect(solver.routes).toHaveLength(0)
})
