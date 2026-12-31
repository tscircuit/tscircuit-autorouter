import { expect, test } from "bun:test"
import { TopologyMergingSolver } from "lib/solvers/TopologyMergingSolver/TopologyMergingSolver"
import { createTopologyMergingTestNode } from "../fixtures/topology-merging-test-utils"

test("TopologyMergingSolver sweep-line active sets complete dense multi-slab meshes without quadratic scan slowdown (#2878)", () => {
  // Mirror #2878's dense multi-slab USB board geometry: 8,000 global cells with
  // ~250 active cells per X slab across thousands of staggered X slabs plus
  // overlapping component and authoritative target obstacle nodes.
  const globalNodes = []
  const rows = 250
  const cols = 32
  for (let row = 0; row < rows; row++) {
    const xShift = row * 0.007
    for (let col = 0; col < cols; col++) {
      const minX = col * 2 + xShift
      const minY = row * 2
      globalNodes.push(
        createTopologyMergingTestNode({
          id: `g_${row}_${col}`,
          bounds: { minX, maxX: minX + 1.8, minY, maxY: minY + 1.8 },
          availableZ: [0, 1, 2, 3],
        }),
      )
    }
  }

  globalNodes.push({
    ...createTopologyMergingTestNode({
      id: "g_target_0",
      bounds: { minX: 5.5, maxX: 6.5, minY: 5.5, maxY: 6.5 },
      availableZ: [0],
    }),
    _containsObstacle: true,
    _containsTarget: true,
  })

  const componentNodes = [
    {
      ...createTopologyMergingTestNode({
        id: "c_0",
        bounds: { minX: 4, maxX: 9, minY: 4, maxY: 9 },
        availableZ: [0, 1],
      }),
      _isComponentTopologyNode: true,
    },
    {
      ...createTopologyMergingTestNode({
        id: "c_1",
        bounds: { minX: 9, maxX: 14, minY: 4, maxY: 9 },
        availableZ: [0, 1, 2, 3],
      }),
      _isComponentTopologyNode: true,
    },
    {
      ...createTopologyMergingTestNode({
        id: "c_overruled_target",
        bounds: { minX: 5.2, maxX: 6.8, minY: 5.2, maxY: 6.8 },
        availableZ: [0],
      }),
      _isComponentTopologyNode: true,
      _containsObstacle: true,
      _containsTarget: true,
    },
  ]

  const solver = new TopologyMergingSolver({
    layerCount: 4,
    nodeGroups: [
      { groupId: "global", nodes: globalNodes, isComponent: false },
      { groupId: "component-0", nodes: componentNodes, isComponent: true },
    ],
  })

  const startMs = performance.now()
  solver.solve()
  const elapsedMs = performance.now() - startMs

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)
  const outputNodes = solver.getOutput()
  expect(outputNodes.length).toBeGreaterThan(globalNodes.length)
  expect(
    outputNodes.some((node) => node.capacityMeshNodeId === "g_target_0"),
  ).toBe(true)
  // Unoptimized O(X*N + X*Y*M) slab filtering took ~60s on this 8,000-node mesh;
  // X/Y sweep-line active sets finish in ~2s even on slower machines.
  expect(elapsedMs).toBeLessThan(10_000)
})
