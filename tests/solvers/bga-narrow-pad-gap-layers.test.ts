import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { InitialBgaTopologySolver } from "lib/solvers/BgaTopologyGeneratorSolver/InitialBgaTopologySolver"
import { ComponentDetectionSolver } from "lib/solvers/ComponentDetectionSolver/ComponentDetectionSolver"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import pedometer from "../../fixtures/bug-reports/bugreport104-pedometer-v1.0.6.unrouted.srj.json" with {
  type: "json",
}

test("InitialBgaTopologySolver excludes the pad layer from bugreport104 BGA gaps narrower than a trace channel", (): void => {
  const baseSrj = structuredClone(pedometer) as SimpleRouteJson
  const detector = new ComponentDetectionSolver({ inputSrj: baseSrj })
  detector.solve()
  const detectedBga = detector
    .getOutput()
    .find((component) => component.componentId === "pcb_component_7")
  expect(detectedBga).toBeDefined()

  const markedComponentObstacles = baseSrj.obstacles.filter(
    (obstacle) => obstacle.componentId === "pcb_component_7",
  )

  const v106Solver = new InitialBgaTopologySolver({
    srj: baseSrj,
    componentBounds: detectedBga!.bounds,
    componentId: "pcb_component_7",
    markedComponentObstacles,
    unmarkedComponentObstacles: [],
    viaDiameter: baseSrj.minViaPadDiameter,
  })
  v106Solver.solve()
  expect(v106Solver.solved).toBe(true)

  const v106Nodes = v106Solver.getOutput()
  const narrowVerticalNodes = v106Nodes.filter((node) =>
    node.capacityMeshNodeId.includes("cmn_v_pcb_component_7_1_4"),
  )
  expect(narrowVerticalNodes).toHaveLength(3)
  expect(narrowVerticalNodes.flatMap((node) => node.availableZ).sort()).toEqual(
    [1, 2, 3],
  )

  const stricterSrj: SimpleRouteJson = {
    ...baseSrj,
    traces: [],
    minTraceWidth: 0.15,
    minTraceToPadEdgeClearance: 0.1,
  }
  const stricterSolver = new InitialBgaTopologySolver({
    srj: stricterSrj,
    componentBounds: detectedBga!.bounds,
    componentId: "pcb_component_7",
    markedComponentObstacles,
    unmarkedComponentObstacles: [],
    viaDiameter: stricterSrj.minViaPadDiameter,
  })
  stricterSolver.solve()
  expect(stricterSolver.solved).toBe(true)

  const stricterNodes = stricterSolver.getOutput()
  const axisGapNodes = stricterNodes.filter(
    (node) =>
      node.capacityMeshNodeId.startsWith("cmn_h_pcb_component_7_") ||
      node.capacityMeshNodeId.startsWith("cmn_v_pcb_component_7_"),
  )
  expect(axisGapNodes).toHaveLength(31 * 3)
  expect(axisGapNodes.some((node) => node.availableZ.includes(0))).toBe(false)

  const diagonalNodes = stricterNodes.filter((node) =>
    node.capacityMeshNodeId.startsWith("cmn_d_pcb_component_7_"),
  )
  expect(diagonalNodes.length).toBeGreaterThan(0)
  expect(diagonalNodes.some((node) => node.availableZ.includes(0))).toBe(true)

  const pipeline = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    stricterSrj,
    { cacheProvider: null },
  )
  while (
    !pipeline.necessaryCrampedPortPointSolver?.solved &&
    !pipeline.failed
  ) {
    pipeline.step()
  }
  expect(pipeline.failed).toBe(false)
  expect(pipeline.necessaryCrampedPortPointSolver?.solved).toBe(true)
})

test("InitialBgaTopologySolver checks per-slot orientation clearance on bottom-layer and depopulated BGA grids", (): void => {
  const gridCoords = [0, 0.65, 1.3]
  const obstacles: Obstacle[] = []
  for (const [row, y] of gridCoords.entries()) {
    for (const [col, x] of gridCoords.entries()) {
      if (row === 2 && col === 2) continue
      const diameter = row === 0 && col === 0 ? 0.42 : 0.35
      obstacles.push({
        obstacleId: `ball_${row}_${col}`,
        componentId: "u_bga",
        type: "rect",
        shape: "circle",
        layers: ["bottom"],
        center: { x, y },
        width: diameter,
        height: diameter,
        connectedTo: [`net_${row}_${col}`],
      })
    }
  }

  // Exact IEEE-754 boundary for 0.65 - 0.35 = 0.30 vs 0.1 + 2 * 0.1 = 0.30:
  // normal 0.35 mm ball pairs keep layer 3 (bottom), while the oversized 0.42 mm
  // corner ball leaves only 0.265 mm < 0.30 mm and drops layer 3.
  const srj: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minTraceToPadEdgeClearance: 0.1,
    minViaPadDiameter: 0.3,
    bounds: { minX: -1, maxX: 3, minY: -1, maxY: 3 },
    obstacles,
    connections: [],
  }

  const solver = new InitialBgaTopologySolver({
    srj,
    componentBounds: { minX: -0.3, maxX: 1.6, minY: -0.3, maxY: 1.6 },
    componentId: "u_bga",
    markedComponentObstacles: obstacles,
    unmarkedComponentObstacles: [],
    viaDiameter: 0.3,
  })
  solver.solve()
  const nodes = solver.getOutput()

  const oversizedCornerGapLayers = nodes
    .filter((node) => node.capacityMeshNodeId.startsWith("cmn_h_u_bga_0_0_"))
    .flatMap((node) => node.availableZ)
    .sort()
  expect(oversizedCornerGapLayers).toEqual([0, 1, 2])

  const exactFitGapLayers = nodes
    .filter((node) => node.capacityMeshNodeId.startsWith("cmn_h_u_bga_1_0_"))
    .flatMap((node) => node.availableZ)
    .sort()
  expect(exactFitGapLayers).toEqual([0, 1, 2, 3])

  const depopulatedNeighborLayers = nodes
    .filter((node) => node.capacityMeshNodeId.startsWith("cmn_v_u_bga_1_2_"))
    .flatMap((node) => node.availableZ)
    .sort()
  expect(depopulatedNeighborLayers).toEqual([0, 1, 2, 3])
})

test("InitialBgaTopologySolver keeps pad layers for sliced 1D strip footprints", (): void => {
  const stripObstacles: Obstacle[] = []
  for (const [row, y] of [0, 0.1, 0.2, 0.3].entries()) {
    for (const [col, x] of [0, 0.5, 1.0].entries()) {
      stripObstacles.push({
        obstacleId: `slice_${row}_${col}`,
        componentId: "conn_slices",
        type: "rect",
        layers: ["top"],
        center: { x, y },
        width: 0.24,
        height: 0.1,
        connectedTo: [`pin_${col}`],
      })
    }
  }

  const solver = new InitialBgaTopologySolver({
    srj: {
      layerCount: 4,
      minTraceWidth: 0.15,
      minTraceToPadEdgeClearance: 0.1,
      minViaPadDiameter: 0.3,
      bounds: { minX: -1, maxX: 2, minY: -0.5, maxY: 1 },
      obstacles: stripObstacles,
      connections: [],
    },
    componentBounds: { minX: -0.2, maxX: 1.2, minY: -0.1, maxY: 0.4 },
    componentId: "conn_slices",
    markedComponentObstacles: stripObstacles,
    unmarkedComponentObstacles: [],
    viaDiameter: 0.3,
  })
  solver.solve()

  const horizontalNodes = solver
    .getOutput()
    .filter((node) => node.capacityMeshNodeId.startsWith("cmn_h_conn_slices_"))
  expect(horizontalNodes).toHaveLength(8 * 4)
  expect(horizontalNodes.some((node) => node.availableZ.includes(0))).toBe(true)
})
