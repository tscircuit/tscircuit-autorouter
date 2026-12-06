import { expect, test } from "bun:test"
import { TopologyMergingSolver } from "lib/solvers/TopologyMergingSolver/TopologyMergingSolver"
import { createTopologyMergingTestNode } from "../fixtures/topology-merging-test-utils"

test("TopologyMergingSolver avoids quadratic O(X*N + X*Y*M) slowdown on dense multi-slab meshes (#2878)", () => {
  // Mirror #2878's USB board density: 8,000 global cells with ~250 active cells per X slab
  // across thousands of staggered X slabs plus an overlapping component group.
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
  expect(solver.getOutput().length).toBeGreaterThan(globalNodes.length)
  // Unoptimized O(X*N + X*Y*M) scan takes >4000ms locally (>8000ms on CI);
  // sweep-line finishes in <500ms locally (~1000ms on slower CI runners).
  expect(elapsedMs).toBeLessThan(3000)
})
