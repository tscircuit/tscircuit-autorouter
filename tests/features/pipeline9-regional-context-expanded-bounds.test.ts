import { expect, test } from "bun:test"
import { getRegionalRoutingContext } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getRegionalRoutingContext"
import type { NodeWithPortPoints, PortPoint } from "lib/types/high-density-types"

// Board-world point coordinates in mm, +X right and +Y up.
function makeNode(id: string, net: string, start: number, end: number, pad?: string): NodeWithPortPoints {
  const ports: [PortPoint, PortPoint] = [
    { x: start, y: 0, z: 0, connectionName: net, rootConnectionName: net, portPointId: `${id}:start` },
    { x: end, y: 0, z: 0, connectionName: net, rootConnectionName: net, portPointId: `${id}:end`, ...(pad ? { pcb_port_id: pad } : {}) },
  ]
  return {
    capacityMeshNodeId: id, center: { x: (start + end) / 2, y: 0 },
    width: end - start, height: 1, availableZ: [0],
    portPoints: ports, portPointsInPairs: [ports],
  }
}

test("regional growth includes newly enclosed planned cells and preserves physical pad anchors", (): void => {
  const first = makeNode("first", "signal", 0, 0.5)
  first.portPoints[0]!.pcb_port_id = "pcb_port_a"
  const plannedNodes = [first, makeNode("second", "signal", 0.5, 3), makeNode("third", "control", 2, 4, "pcb_port_c"), makeNode("fourth", "power", 3.5, 6), makeNode("outside", "outside", 10, 11)]
  const original = structuredClone(plannedNodes)
  const context = getRegionalRoutingContext({
    node: first,
    routingNode: { ...first, center: { x: 0, y: 0 }, width: 2, height: 2 },
    plannedNodes,
    requiredNodeIds: new Set(),
    reservedTerminals: plannedNodes.flatMap(node => node.portPoints.map(point => ({ ...point, traceThickness: 0.08 }))),
  })
  expect(context.nodes.map(node => node.capacityMeshNodeId)).toEqual(["first", "second", "third", "fourth"])
  expect(context.routingNode.center.x + context.routingNode.width / 2).toBeGreaterThanOrEqual(6)
  expect(context.plannedNode.portPoints).toContainEqual(expect.objectContaining({ pcb_port_id: "pcb_port_a", x: 0, y: 0, z: 0 }))
  expect(context.plannedNode.portPoints).toContainEqual(expect.objectContaining({ pcb_port_id: "pcb_port_c", x: 4, y: 0, z: 0 }))
  expect(context.plannedNode.portPoints.some(point => point.rootConnectionName === "signal" && point.x === 0.5)).toBe(false)
  expect(context.reservedTerminals.some(point => point.rootConnectionName === "signal" && point.x === 0.5)).toBe(false)
  expect(plannedNodes).toEqual(original)
})
