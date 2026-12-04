import { expect, spyOn, test } from "bun:test"
import {
  distance,
  pointToSegmentDistance,
  segmentToSegmentMinDistance,
} from "@tscircuit/math-utils"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { Node } from "lib/data-structures/SingleRouteCandidatePriorityQueue"
import { MultiHeadPolyLineIntraNodeSolver } from "lib/solvers/HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/MultiHeadPolyLineIntraNodeSolver"
import type { PolyLine2 } from "lib/solvers/HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/types2"
import { SingleHighDensityRouteSolver6_VertHorzLayer_FutureCost } from "lib/solvers/HighDensitySolver/SingleHighDensityRouteSolver6_VertHorzLayer_FutureCost"

function computeReferenceMinGaps(
  polyLines: PolyLine2[],
  availableZ: number[],
  traceWidth: number,
  viaDiameter: number,
  connMap: ConnectivityMap,
): number[] {
  const minGaps: number[] = []
  for (let i = 0; i < polyLines.length; i++) {
    const path1 = [
      polyLines[i]!.start,
      ...polyLines[i]!.mPoints,
      polyLines[i]!.end,
    ]
    const vias1 = path1.filter((point) => point.z1 !== point.z2)
    for (let j = i + 1; j < polyLines.length; j++) {
      if (
        connMap.areIdsConnected(
          polyLines[i]!.connectionName,
          polyLines[j]!.connectionName,
        )
      ) {
        continue
      }
      const path2 = [
        polyLines[j]!.start,
        ...polyLines[j]!.mPoints,
        polyLines[j]!.end,
      ]
      const vias2 = path2.filter((point) => point.z1 !== point.z2)
      let minGap = 1
      for (const zLayer of availableZ) {
        for (let a = 0; a < path1.length - 1; a++) {
          if (path1[a]!.z2 !== zLayer) continue
          for (let b = 0; b < path2.length - 1; b++) {
            if (path2[b]!.z2 !== zLayer) continue
            minGap = Math.min(
              minGap,
              segmentToSegmentMinDistance(
                path1[a]!,
                path1[a + 1]!,
                path2[b]!,
                path2[b + 1]!,
              ) - traceWidth,
            )
          }
        }
        for (const via of vias1) {
          for (let b = 0; b < path2.length - 1; b++) {
            if (path2[b]!.z2 !== zLayer) continue
            minGap = Math.min(
              minGap,
              pointToSegmentDistance(via, path2[b]!, path2[b + 1]!) -
                traceWidth / 2 -
                viaDiameter / 2,
            )
          }
        }
        for (const via of vias2) {
          for (let a = 0; a < path1.length - 1; a++) {
            if (path1[a]!.z2 !== zLayer) continue
            minGap = Math.min(
              minGap,
              pointToSegmentDistance(via, path1[a]!, path1[a + 1]!) -
                traceWidth / 2 -
                viaDiameter / 2,
            )
          }
        }
        for (const via1 of vias1) {
          for (const via2 of vias2) {
            minGap = Math.min(minGap, distance(via1, via2) - viaDiameter)
          }
        }
      }
      minGaps.push(minGap)
    }
  }
  return minGaps
}

test("via-column clearance memoization reuses XY checks across layers, honors ancestor vias, and matches reference minGaps", (): void => {
  const solver = new SingleHighDensityRouteSolver6_VertHorzLayer_FutureCost({
    connectionName: "net_a",
    obstacleRoutes: [
      {
        connectionName: "net_b",
        traceThickness: 0.15,
        viaDiameter: 0.3,
        route: [
          { x: -0.8, y: -0.8, z: 1 },
          { x: -0.8, y: 0.8, z: 1 },
        ],
        vias: [{ x: 0.7, y: 0.7 }],
      },
    ],
    minDistBetweenEnteringPoints: 0.1,
    bounds: { minX: -2, maxX: 2, minY: -2, maxY: 2 },
    A: { x: -2, y: -2, z: 0 },
    B: { x: 2, y: 2, z: 3 },
    layerCount: 4,
    availableZ: [0, 1, 2, 3],
    futureConnections: [
      {
        connectionName: "net_c",
        points: [
          { x: -1.5, y: 1.5, z: 2 },
          { x: 1.5, y: 1.5, z: 2 },
        ],
      },
    ],
    captureSearchDebug: false,
  })

  const segSearchSpy = spyOn(solver.obstacleSegmentIndex!, "search")
  const margin = solver.viaDiameter / 2 + solver.obstacleMargin / 2
  try {
    for (const z of [0, 1, 2, 3]) {
      const clearNode: Node = {
        x: 0,
        y: 0,
        z,
        g: 0,
        h: 0,
        f: 0,
        parent: null,
      }
      expect(solver.isNodeTooCloseToObstacle(clearNode, margin, true)).toBe(
        false,
      )
    }
    expect(segSearchSpy).toHaveBeenCalledTimes(1)

    const parentWithNearbyVia: Node = {
      x: 0.1,
      y: 0,
      z: 1,
      g: 0,
      h: 0,
      f: 0,
      parent: {
        x: 0.1,
        y: 0,
        z: 0,
        g: 0,
        h: 0,
        f: 0,
        parent: null,
      },
    }
    const viaNearAncestor: Node = {
      x: 0,
      y: 0,
      z: 2,
      g: 0,
      h: 0,
      f: 0,
      parent: parentWithNearbyVia,
    }
    expect(solver.isNodeTooCloseToObstacle(viaNearAncestor, margin, true)).toBe(
      true,
    )

    expect(
      solver.isNodeTooCloseToObstacle(
        { x: 0, y: 0, z: 0, g: 0, h: 0, f: 0, parent: null },
        1.5,
        true,
      ),
    ).toBe(true)
    expect(segSearchSpy).toHaveBeenCalledTimes(2)
  } finally {
    segSearchSpy.mockRestore()
  }

  const connMap = new ConnectivityMap({ net1: ["line_a", "line_c"] })
  const multiHead = new MultiHeadPolyLineIntraNodeSolver({
    nodeWithPortPoints: {
      capacityMeshNodeId: "min-gap-parity",
      center: { x: 0, y: 0 },
      width: 6,
      height: 6,
      availableZ: [0, 1, 2, 3],
      portPoints: [],
    },
    connMap,
    viaDiameter: 0.3,
  })
  const lines: PolyLine2[] = [
    {
      connectionName: "line_a",
      start: { x: -2, y: -1, z1: 0, z2: 0 },
      mPoints: [
        { x: -0.4, y: -0.2, z1: 0, z2: 2 },
        { x: 0.5, y: 0.4, z1: 2, z2: 2 },
      ],
      end: { x: 2, y: 1, z1: 2, z2: 2 },
    },
    {
      connectionName: "line_b",
      start: { x: -2, y: 1, z1: 1, z2: 1 },
      mPoints: [
        { x: -0.1, y: -0.1, z1: 1, z2: 2 },
        { x: 1.2, y: -0.8, z1: 2, z2: 3 },
      ],
      end: { x: 2, y: -1, z1: 3, z2: 3 },
    },
    {
      connectionName: "line_c",
      start: { x: -2, y: 0, z1: 0, z2: 0 },
      mPoints: [{ x: 0, y: 0, z1: 0, z2: 0 }],
      end: { x: 2, y: 0, z1: 0, z2: 0 },
    },
  ]
  expect(multiHead.computeMinGapBtwPolyLines(lines)).toEqual(
    computeReferenceMinGaps(
      lines,
      [0, 1, 2, 3],
      multiHead.traceWidth,
      multiHead.viaDiameter,
      connMap,
    ),
  )
})
