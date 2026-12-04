import {
  doBoundsOverlap,
  getBoundFromCenteredRect,
} from "@tscircuit/math-utils"
import { RectDiffPipeline } from "@tscircuit/rectdiff"
import { BasePipelineSolver, definePipelineStep } from "@tscircuit/solver-utils"
import type { BaseSolver, PipelineStep } from "@tscircuit/solver-utils"
import { GapFill } from "lib/solvers/BgaTopologyGeneratorSolver/GapFill"
import { InitialBgaTopologySolver } from "lib/solvers/BgaTopologyGeneratorSolver/InitialBgaTopologySolver"
import { MergeMeshNodes } from "lib/solvers/BgaTopologyGeneratorSolver/MergeMeshNodes"
import { RemoveMeshNodeOverlappingWithUnmarkedObstacle } from "lib/solvers/BgaTopologyGeneratorSolver/RemoveMeshNodeOverlappingSolver"
import {
  TopologyGenerator,
  type TopologyGeneratorSolverOutput,
  type TopologyGeneratorSolverParams,
} from "lib/solvers/TopologyPlanningSolver/TopologyGenerator"
import type { GraphicsObject } from "graphics-debug"
import type { CapacityMeshNode, Obstacle } from "lib/types"
import { areNodesBordering } from "lib/utils/areNodesBordering"
import { createRectFromCapacityNode } from "lib/utils/createRectFromCapacityNode"
import { getBoundsForObstacles } from "lib/utils/getBoundsForObstacles"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { BgaGrid } from "./bga-grid"
import { getBgaTargetsNeedingViaAccess } from "./getBgaTargetsNeedingViaAccess"
import { replaceBgaFreeRegionsWithViaRegions } from "./replaceBgaFreeRegionsWithViaRegions"

export class BgaTopologyGeneratorSolver extends BasePipelineSolver<TopologyGeneratorSolverParams> {
  static readonly componentKind = "bga"

  initialTopologySolver!: InitialBgaTopologySolver
  removeMeshNodeOverlappingWithUnmarkedObstacle!: RemoveMeshNodeOverlappingWithUnmarkedObstacle
  gapfillDueToNodeRemoval!: GapFill
  mergeMeshNodes!: MergeMeshNodes
  freeSpaceTopology!: RectDiffPipeline
  targetsNeedingViaAccess: CapacityMeshNode[] = []
  markedComponentObstacles: Obstacle[] = []
  unmarkedComponentObstacles: Obstacle[] = []

  pipelineDef: PipelineStep<BaseSolver>[] = [
    definePipelineStep(
      "initialTopologySolver",
      InitialBgaTopologySolver,
      (bgaTopologyGeneratorSolver: BgaTopologyGeneratorSolver) => [
        {
          srj: bgaTopologyGeneratorSolver.inputProblem.inputSrj,
          componentBounds:
            bgaTopologyGeneratorSolver.inputProblem.detectedComponent.bounds,
          componentId:
            bgaTopologyGeneratorSolver.inputProblem.detectedComponent
              .componentId,
          markedComponentObstacles:
            bgaTopologyGeneratorSolver.markedComponentObstacles,
          unmarkedComponentObstacles:
            bgaTopologyGeneratorSolver.unmarkedComponentObstacles,
          viaDiameter: bgaTopologyGeneratorSolver.inputProblem.viaDiameter,
        },
      ],
    ),
    definePipelineStep(
      "removeMeshNodeOverlappingWithUnmarkedObstacle",
      RemoveMeshNodeOverlappingWithUnmarkedObstacle,
      (bgaTopologyGeneratorSolver: BgaTopologyGeneratorSolver) => [
        {
          meshNodes:
            bgaTopologyGeneratorSolver.initialTopologySolver.getOutput(),
          obstacles: bgaTopologyGeneratorSolver.unmarkedComponentObstacles,
          layerCount:
            bgaTopologyGeneratorSolver.inputProblem.inputSrj.layerCount,
        },
      ],
    ),
    definePipelineStep(
      "gapfillDueToNodeRemoval",
      GapFill,
      (bgaTopologyGeneratorSolver: BgaTopologyGeneratorSolver) => [
        {
          meshNodes:
            bgaTopologyGeneratorSolver.removeMeshNodeOverlappingWithUnmarkedObstacle.getOutput(),
          unmarkedComponentObstacles:
            bgaTopologyGeneratorSolver.unmarkedComponentObstacles,
          layerCount:
            bgaTopologyGeneratorSolver.inputProblem.inputSrj.layerCount,
        },
      ],
    ),
    definePipelineStep(
      "mergeMeshNodes",
      MergeMeshNodes,
      (bgaTopologyGeneratorSolver: BgaTopologyGeneratorSolver) => [
        {
          meshNodes:
            bgaTopologyGeneratorSolver.gapfillDueToNodeRemoval.getOutput(),
          layerCount:
            bgaTopologyGeneratorSolver.inputProblem.inputSrj.layerCount,
        },
      ],
      {
        onSolved: (
          bgaTopologyGeneratorSolver: BgaTopologyGeneratorSolver,
        ): void => {
          bgaTopologyGeneratorSolver.findTargetsNeedingViaAccess()
        },
      },
    ),
    definePipelineStep(
      "freeSpaceTopology",
      RectDiffPipeline,
      (bgaTopologyGeneratorSolver: BgaTopologyGeneratorSolver) => [
        {
          simpleRouteJson: {
            ...bgaTopologyGeneratorSolver.inputProblem.inputSrj,
            connections: [],
          },
          maxGapFillPasses: 4,
        },
      ],
    ),
  ]

  constructor(public readonly inputProblem: TopologyGeneratorSolverParams) {
    super(inputProblem)
  }

  override _setup(): void {
    const componentBounds = this.inputProblem.detectedComponent.bounds
    const componentId = this.inputProblem.detectedComponent.componentId
    const markedComponentObstacles: Obstacle[] = []
    const unmarkedComponentObstacles: Obstacle[] = []

    for (const obstacle of this.inputProblem.inputSrj.obstacles) {
      const obstacleBounds = getBoundFromCenteredRect(obstacle)

      if (!doBoundsOverlap(componentBounds, obstacleBounds)) {
        continue
      }

      if (obstacle.componentId === componentId) {
        markedComponentObstacles.push(obstacle)
        continue
      }

      unmarkedComponentObstacles.push(obstacle)
    }

    this.markedComponentObstacles = markedComponentObstacles
    this.unmarkedComponentObstacles = unmarkedComponentObstacles
  }

  private hasFixedSurfaceRoutes(): boolean {
    const surfaceLayers = new Set(
      this.unmarkedComponentObstacles.flatMap((obstacle) => obstacle.layers),
    )
    const bounds = this.inputProblem.detectedComponent.bounds
    return (
      this.inputProblem.inputSrj.traces?.some(
        (trace) =>
          trace.isFixed &&
          trace.route.some((point, index) => {
            const previous = trace.route[index - 1]
            if (
              point.route_type !== "wire" ||
              previous?.route_type !== "wire" ||
              previous.layer !== point.layer ||
              !surfaceLayers.has(point.layer) ||
              Math.hypot(point.x - previous.x, point.y - previous.y) < 1e-9
            )
              return false
            const radius = Math.max(previous.width, point.width) / 2
            return doBoundsOverlap(bounds, {
              minX: Math.min(previous.x, point.x) - radius,
              maxX: Math.max(previous.x, point.x) + radius,
              minY: Math.min(previous.y, point.y) - radius,
              maxY: Math.max(previous.y, point.y) + radius,
            })
          }),
      ) === true
    )
  }

  private findTargetsNeedingViaAccess(): void {
    if (this.unmarkedComponentObstacles.length === 0) return

    const bgaGrid = BgaGrid.fromObstacles(this.markedComponentObstacles)
    if (!bgaGrid) return
    const viaDiameter =
      this.inputProblem.viaDiameter ??
      getViaDimensions(this.inputProblem.inputSrj).padDiameter
    const hasNarrowPadGaps =
      bgaGrid.pitchX - bgaGrid.padWidth < viaDiameter ||
      bgaGrid.pitchY - bgaGrid.padHeight < viaDiameter
    const hasFixedCopper = this.hasFixedSurfaceRoutes()
    if (!hasNarrowPadGaps && !hasFixedCopper) return

    // Fixed copper can close a surface exit that is open in the pad-only grid.
    // Retain continuous via space beside targets before reserving that copper.
    if (hasFixedCopper) {
      this.targetsNeedingViaAccess = this.mergeMeshNodes
        .getOutput()
        .filter((node) => node._containsTarget)
      return
    }
    this.targetsNeedingViaAccess = getBgaTargetsNeedingViaAccess({
      routingRegions: this.mergeMeshNodes.getOutput(),
      bounds: getBoundsForObstacles(this.markedComponentObstacles),
    })
  }

  override getConstructorParams(): readonly [TopologyGeneratorSolverParams] {
    return [this.inputProblem] as const
  }

  override getOutput(): TopologyGeneratorSolverOutput {
    const routingRegions: CapacityMeshNode[] =
      this.mergeMeshNodes?.getOutput() ??
      this.gapfillDueToNodeRemoval?.getOutput() ??
      this.removeMeshNodeOverlappingWithUnmarkedObstacle?.getOutput() ??
      []

    if (this.targetsNeedingViaAccess.length === 0) return { routingRegions }

    const srj = this.inputProblem.inputSrj
    const viaDiameter =
      this.inputProblem.viaDiameter ?? getViaDimensions(srj).padDiameter
    const viaClearance =
      srj.minViaEdgeToPadEdgeClearance ??
      this.inputProblem.obstacleMargin ??
      0.15
    const minimumViaRegionDimension = viaDiameter + viaClearance * 2
    const hasFixedCopper = this.hasFixedSurfaceRoutes()
    const viaRegions = this.freeSpaceTopology
      .getOutput()
      .meshNodes.filter(
        (node) =>
          !node._containsObstacle &&
          !node._containsTarget &&
          node.availableZ.length === srj.layerCount &&
          node.width > minimumViaRegionDimension &&
          node.height > minimumViaRegionDimension &&
          (hasFixedCopper ||
            this.targetsNeedingViaAccess.some((target) =>
              areNodesBordering(node, target),
            )),
      )
      .map((node) => ({
        ...node,
        capacityMeshNodeId: `${this.inputProblem.detectedComponent.componentId}:via-space:${node.capacityMeshNodeId}`,
      }))
    if (viaRegions.length === 0) return { routingRegions }
    return {
      routingRegions: replaceBgaFreeRegionsWithViaRegions({
        routingRegions,
        viaRegions,
      }),
    }
  }

  override initialVisualize(): GraphicsObject | null {
    return {
      rects: [
        {
          center: {
            x:
              (this.inputProblem.detectedComponent.bounds.minX +
                this.inputProblem.detectedComponent.bounds.maxX) /
              2,
            y:
              (this.inputProblem.detectedComponent.bounds.minY +
                this.inputProblem.detectedComponent.bounds.maxY) /
              2,
          },
          width:
            this.inputProblem.detectedComponent.bounds.maxX -
            this.inputProblem.detectedComponent.bounds.minX,
          height:
            this.inputProblem.detectedComponent.bounds.maxY -
            this.inputProblem.detectedComponent.bounds.minY,
          fill: "rgba(0,0,0,0)",
          stroke: "rgba(30,30,30,0.65)",
          label: `bga ${this.inputProblem.detectedComponent.componentId}`,
        },
        ...this.markedComponentObstacles.map((obstacle: Obstacle) => ({
          center: obstacle.center,
          width: obstacle.width,
          height: obstacle.height,
          fill: "rgba(255,0,0,0.18)",
          stroke: "rgba(255,0,0,0.52)",
          label: `pad ${obstacle.obstacleId ?? "obstacle"}`,
        })),
        ...this.unmarkedComponentObstacles.map((obstacle: Obstacle) => ({
          center: obstacle.center,
          width: obstacle.width,
          height: obstacle.height,
          fill: "rgba(255,140,0,0.14)",
          stroke: "rgba(255,140,0,0.42)",
          label: `foreign ${obstacle.obstacleId ?? "obstacle"}`,
        })),
      ],
    }
  }

  override finalVisualize(): GraphicsObject | null {
    return {
      rects: this.getOutput().routingRegions.map((node: CapacityMeshNode) => ({
        ...createRectFromCapacityNode(node, { rectMargin: 0.01 }),
        fill: node._containsObstacle
          ? "rgba(255,0,0,0.16)"
          : "rgba(0,120,255,0.12)",
        stroke: node._containsObstacle
          ? "rgba(255,0,0,0.36)"
          : "rgba(0,120,255,0.42)",
      })),
    }
  }
}

TopologyGenerator.register(BgaTopologyGeneratorSolver)
