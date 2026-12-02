import { expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { getRegionalRoutingContext } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getRegionalRoutingContext"
import { Pipeline9HighDensitySolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9HighDensitySolver"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import type { HighDensityRoute, NodeWithPortPoints, PortPoint } from "lib/types/high-density-types"

// Board-world points in mm, +X right and +Y up.
function makeNode(id: string, net: string, start: number, end: number, y: number, z: number, pad?: string): NodeWithPortPoints {
  const ports: [PortPoint, PortPoint] = [
    { x: start, y, z, connectionName: net, rootConnectionName: net, portPointId: `${id}:start` },
    { x: end, y, z, connectionName: net, rootConnectionName: net, portPointId: `${id}:end`, ...(pad ? { pcb_port_id: pad } : {}) },
  ]
  return {
    capacityMeshNodeId: id, center: { x: (start + end) / 2, y },
    width: end - start, height: 2, availableZ: [z], portPoints: ports, portPointsInPairs: [ports],
  }
}

test("regional port clearance collects new interior cells while retaining outside boundary connections", (): void => {
  const first = makeNode("first", "signal", 0, 0.5, 0, 0)
  first.portPoints[0]!.pcb_port_id = "pcb_port_a"
  const second = makeNode("second", "control", 0.4, 1.5, 0.4, 1)
  const third = makeNode("third", "aux", 1.6, 1.7, 0, 0, "pcb_port_c")
  const outside = makeNode("outside", "control", 1.5, 10, 0.4, 1)
  const nodes = [first, second, third, outside]
  const originalNodes = structuredClone(nodes)
  const immutable: PreloadedHighDensityRoute = {
    connectionName: "fixed", rootConnectionName: "fixed", isFixed: true,
    preloadedTraceIndex: 0, preloadedRouteIndex: 0, traceThickness: 0.08, viaDiameter: 0.35,
    route: [{ x: 5, y: -1, z: 0 }, { x: 6, y: -1, z: 0 }], vias: [],
  }
  const originalCopper = structuredClone(immutable)
  const solver = new Pipeline9HighDensitySolver({
    nodePortPoints: nodes, fixedHdRoutes: [immutable],
    connMap: new ConnectivityMap({ signal: ["signal"], control: ["control"], aux: ["aux"], fixed: ["fixed"] }),
    obstacles: [], layerCount: 4, traceWidth: 0.08, viaDiameter: 0.35,
    obstacleMargin: 0.1, effort: 1, includeBoardObstacles: true, allowViaInPad: false,
  })
  const completed: HighDensityRoute = {
    connectionName: "control", rootConnectionName: "control", traceThickness: 0.08, viaDiameter: 0.35,
    route: [{ x: 0.4, y: 0.4, z: 1 }, { x: 1.5, y: 0.4, z: 1 }], vias: [],
  }
  const regionalState = solver as unknown as {
    completedRouteNodeIds: Map<HighDensityRoute, NodeWithPortPoints["capacityMeshNodeId"]>
    startRegionalFallback(): void
    activeRegionalContext?: ReturnType<typeof getRegionalRoutingContext>
  }
  solver.routes.push(completed)
  regionalState.completedRouteNodeIds.set(completed, second.capacityMeshNodeId)
  solver.activeNode = first
  regionalState.startRegionalFallback()
  const context = regionalState.activeRegionalContext!
  expect(context.nodes.map((node: NodeWithPortPoints) => node.capacityMeshNodeId)).toEqual(["first", "second", "third"])
  expect(solver.activeFallbackSolver!.params.nodeWithPortPoints.portPoints).toContainEqual(expect.objectContaining({ pcb_port_id: "pcb_port_c", x: 1.7, y: 0, z: 0 }))
  expect(solver.activeFallbackSolver!.params.nodeWithPortPoints.portPoints).toContainEqual(expect.objectContaining({ pcb_port_id: "pcb_port_a", x: 0, y: 0, z: 0 }))
  expect(context.plannedNode.portPoints).toContainEqual(expect.objectContaining({ connectionName: "control", x: 1.5, y: 0.4, z: 1 }))
  expect(immutable).toEqual(originalCopper)
  expect(nodes).toEqual(originalNodes)
})
