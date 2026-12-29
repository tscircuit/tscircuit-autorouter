import { expect, test } from "bun:test"
import { splitNodesAroundViaKeepouts } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/splitNodesAroundViaKeepouts"
import type { CapacityMeshNode, Obstacle } from "lib/types"

test("splitNodesAroundViaKeepouts isolates blocked via layers while preserving unblocked buried spans", (): void => {
  const baseTwoLayerNode: CapacityMeshNode = {
    capacityMeshNodeId: "mesh_0",
    center: { x: 0, y: 0 },
    width: 20,
    height: 20,
    layer: "z0,1",
    availableZ: [0, 1],
  }
  const throughKeepout: Obstacle = {
    obstacleId: "keepout_through",
    type: "rect",
    layers: ["top", "bottom"],
    center: { x: 0, y: 0 },
    width: 6,
    height: 4,
    connectedTo: [],
    isViaKeepout: true,
  }

  const twoLayerSplit = splitNodesAroundViaKeepouts({
    nodes: [baseTwoLayerNode],
    viaKeepoutObstacles: [throughKeepout],
    viaDiameter: 2,
    layerCount: 2,
    allowBlindAndBuriedVias: false,
  })

  const exteriorTwoLayerNodes = twoLayerSplit.filter(
    (node) => node.availableZ.length === 2,
  )
  const interiorSingleLayerNodes = twoLayerSplit.filter(
    (node) => node.availableZ.length === 1,
  )
  expect(exteriorTwoLayerNodes).toHaveLength(4)
  expect(interiorSingleLayerNodes).toHaveLength(2)
  expect(
    interiorSingleLayerNodes.map((node) => node.availableZ[0]).sort(),
  ).toEqual([0, 1])

  // Every multi-layer exterior node must sit outside the keepout expanded by viaRadius = 1
  for (const node of exteriorTwoLayerNodes) {
    const separatedInX =
      node.center.x + node.width / 2 <= -4 ||
      node.center.x - node.width / 2 >= 4
    const separatedInY =
      node.center.y + node.height / 2 <= -3 ||
      node.center.y - node.height / 2 >= 3
    expect(separatedInX || separatedInY).toBe(true)
  }

  // On a 4-layer board with blind/buried vias enabled, an inner1 (z=1) keepout
  // isolates z=0 and z=1 while preserving the contiguous buried span [2, 3].
  const baseFourLayerNode: CapacityMeshNode = {
    capacityMeshNodeId: "mesh_4l",
    center: { x: 0, y: 0 },
    width: 20,
    height: 20,
    layer: "z0,1,2,3",
    availableZ: [0, 1, 2, 3],
  }
  const innerKeepout: Obstacle = {
    obstacleId: "keepout_inner1",
    type: "rect",
    layers: ["inner1"],
    center: { x: 0, y: 0 },
    width: 4,
    height: 4,
    connectedTo: [],
    isViaKeepout: true,
  }

  const fourLayerSplit = splitNodesAroundViaKeepouts({
    nodes: [baseFourLayerNode],
    viaKeepoutObstacles: [innerKeepout],
    viaDiameter: 1,
    layerCount: 4,
    allowBlindAndBuriedVias: true,
  })
  const interiorFourLayerPieces = fourLayerSplit.filter(
    (node) => Math.abs(node.center.x) < 1e-6 && Math.abs(node.center.y) < 1e-6,
  )
  expect(interiorFourLayerPieces.map((node) => node.availableZ)).toEqual([
    [0],
    [1],
    [2, 3],
  ])
})
