import {
  constrainPortPointsToClearSpans,
  type PortPointClearSpans,
} from "./constrainPortPointsToClearSpans"
import { BaseSolver } from "@tscircuit/solver-utils"
import { GraphicsObject } from "graphics-debug"
import { Obstacle } from "lib/types"
import type { CapacityMeshNodeId } from "lib/types/capacity-mesh-types"
import { NodeWithPortPoints } from "lib/types/high-density-types"
import { getBoundsFromNodeWithPortPoints } from "lib/utils/getBoundsFromNodeWithPortPoints"
import { InputNodeWithPortPoints } from "../PortPointPathingSolver/PortPointPathingSolver"
import {
  Bounds,
  OwnerPair,
  OwnerPairKey,
  PortPointWithOwnerPair,
  SharedEdge,
} from "./types"
import {
  determineOwnerPair,
  indexPortPointOwnerNodes,
} from "./determineOwnerPair"
import { getOwnerPairKey } from "./getOwnerPairKey"
import { precomputeSharedEdges } from "./precomputeSharedEdges"
import { redistributePortPointsOnSharedEdge } from "./redistributePortPointsOnSharedEdge"
import { shouldIgnorePortPoint } from "./shouldIgnorePortPoint"
import { shouldIgnoreSharedEdge } from "./shouldIgnoreSharedEdge"
import { visualizeUniformPortDistribution } from "./visualizeUniformPortDistribution"

export interface UniformPortDistributionSolverInput {
  nodeWithPortPoints: NodeWithPortPoints[]
  inputNodesWithPortPoints: InputNodeWithPortPoints[]
  obstacles: Obstacle[]
  layerCount?: number
  minimumPortSpacing?: number
  getPortPointClearSpans?: PortPointClearSpans
  /** Redistribute using physical bounds and per-layer obstacles. */
  useLayerAwareGeometry?: boolean
  preserveSolitaryPorts?: boolean
  isPortPointClear?: (
    point: NodeWithPortPoints["portPoints"][number],
    options?: { includeClearance?: boolean },
  ) => boolean
}

/**
 * Redistributes port points uniformly along the sides of nodes to optimize
 * routing density and prevent congestion.
 *
 * This solver:
 * 1. Determines an owner pair of capacity nodes for each port point.
 * 2. Precomputes the shared edge for each owner pair.
 * 3. Evenly spaces "family" port points along their shared edge.
 */
export class UniformPortDistributionSolver extends BaseSolver {
  override getSolverName(): string {
    return "UniformPortDistributionSolver"
  }

  mapOfNodeIdToBounds = new Map<string, Bounds>()
  mapOfOwnerPairToPortPoints = new Map<OwnerPairKey, PortPointWithOwnerPair[]>()
  mapOfOwnerPairToSharedEdge = new Map<OwnerPairKey, SharedEdge>()
  ownerPairsToProcess: OwnerPairKey[] = []
  currentOwnerPairBeingProcessed: OwnerPairKey | null = null
  redistributedNodes: NodeWithPortPoints[] = []
  private readonly reservedPortPoints: NodeWithPortPoints["portPoints"] = []
  private readonly inputNodeById = new Map<
    CapacityMeshNodeId,
    InputNodeWithPortPoints
  >()

  constructor(private input: UniformPortDistributionSolverInput) {
    super()
    for (const inputNode of input.inputNodesWithPortPoints) {
      if (!this.inputNodeById.has(inputNode.capacityMeshNodeId)) {
        this.inputNodeById.set(inputNode.capacityMeshNodeId, inputNode)
      }
    }
    for (const node of input.nodeWithPortPoints) {
      // Off-edge duplicate ports must not expand the rectangles used to find
      // adjacency, or the shared edge disappears before we can space them.
      this.mapOfNodeIdToBounds.set(
        node.capacityMeshNodeId,
        !input.useLayerAwareGeometry
          ? getBoundsFromNodeWithPortPoints(node)
          : {
              minX: node.center.x - node.width / 2,
              maxX: node.center.x + node.width / 2,
              minY: node.center.y - node.height / 2,
              maxY: node.center.y + node.height / 2,
            },
      )
    }

    const uniqueOwnerPairs = new Map<OwnerPairKey, OwnerPair>()
    const connectionNodeIdsByPortPointId = indexPortPointOwnerNodes(
      input.inputNodesWithPortPoints,
    )
    for (const node of input.nodeWithPortPoints) {
      for (const portPoint of node.portPoints) {
        if (!portPoint.portPointId) continue
        const ownerNodeIds = determineOwnerPair({
          portPointId: portPoint.portPointId,
          currentNodeId: node.capacityMeshNodeId,
          inputNodes: input.inputNodesWithPortPoints,
          connectionNodeIdsByPortPointId,
        })
        const ownerPairKey = getOwnerPairKey(ownerNodeIds)
        const existing = this.mapOfOwnerPairToPortPoints.get(ownerPairKey) ?? []
        const alreadyPresent = existing.some(
          (point) =>
            point.portPointId && point.portPointId === portPoint.portPointId,
        )
        if (!alreadyPresent) {
          existing.push({
            ...portPoint,
            ownerNodeIds,
            ownerPairKey,
          })
        }
        this.mapOfOwnerPairToPortPoints.set(ownerPairKey, existing)
        uniqueOwnerPairs.set(ownerPairKey, ownerNodeIds)
      }
    }

    for (const points of this.mapOfOwnerPairToPortPoints.values()) {
      for (const point of points) {
        if (
          shouldIgnorePortPoint({
            portPoint: point,
            ownerNodeIds: point.ownerNodeIds,
            inputNodeById: this.inputNodeById,
          })
        )
          this.reservedPortPoints.push(point)
      }
    }

    this.mapOfOwnerPairToSharedEdge = precomputeSharedEdges({
      ownerPairs: Array.from(uniqueOwnerPairs.values()),
      nodeBounds: this.mapOfNodeIdToBounds,
    })

    this.ownerPairsToProcess = Array.from(
      this.mapOfOwnerPairToSharedEdge.keys(),
    )
    this.ownerPairsToProcess.sort((a, b) => {
      const edgeA = this.mapOfOwnerPairToSharedEdge.get(a)!
      const edgeB = this.mapOfOwnerPairToSharedEdge.get(b)!
      // Reserve narrow crossings before adjacent edges consume their clearance.
      if (input.getPortPointClearSpans && edgeA.length !== edgeB.length) {
        return edgeA.length - edgeB.length
      }
      return edgeA.center.x - edgeB.center.x || edgeA.center.y - edgeB.center.y
    })
  }

  private isPortPointClear(
    point: NodeWithPortPoints["portPoints"][number],
    options?: { includeClearance?: boolean },
  ): boolean {
    if (this.input.isPortPointClear?.(point, options) === false) return false
    const minimumSpacing = this.input.minimumPortSpacing ?? 0
    if (minimumSpacing <= 0) return true
    return this.reservedPortPoints.every(
      (fixed) =>
        fixed.z !== point.z ||
        (fixed.rootConnectionName ?? fixed.connectionName) ===
          (point.rootConnectionName ?? point.connectionName) ||
        Math.hypot(fixed.x - point.x, fixed.y - point.y) >=
          minimumSpacing - 1e-9,
    )
  }

  step(): void {
    if (this.ownerPairsToProcess.length === 0) {
      this.rebuildNodes()
      this.solved = true
      return
    }

    this.currentOwnerPairBeingProcessed = this.ownerPairsToProcess.shift()!
    const ownerPairKey = this.currentOwnerPairBeingProcessed
    const sharedEdge = this.mapOfOwnerPairToSharedEdge.get(ownerPairKey)
    if (!sharedEdge) return

    const familyRaw = this.mapOfOwnerPairToPortPoints.get(ownerPairKey) ?? []
    const blockedOnAnotherLayer = shouldIgnoreSharedEdge({
      sharedEdge,
      obstacles: this.input.obstacles,
    })
    if (!this.input.useLayerAwareGeometry && blockedOnAnotherLayer) return
    const portCountByLayer = new Map<number, number>()
    for (const portPoint of familyRaw) {
      portCountByLayer.set(
        portPoint.z,
        (portCountByLayer.get(portPoint.z) ?? 0) + 1,
      )
    }
    const family: PortPointWithOwnerPair[] = []
    for (const portPoint of familyRaw) {
      // A solitary crossing already has all the available spacing. Preserve
      // its obstacle-aligned placement rather than moving it into fixed copper.
      if (
        this.input.preserveSolitaryPorts &&
        blockedOnAnotherLayer &&
        portCountByLayer.get(portPoint.z) === 1 &&
        this.isPortPointClear(portPoint)
      ) {
        continue
      }
      if (
        (this.input.getPortPointClearSpans ||
          !shouldIgnoreSharedEdge({
            sharedEdge,
            obstacles: this.input.obstacles,
            z: this.input.useLayerAwareGeometry ? portPoint.z : undefined,
            layerCount: this.input.layerCount,
          })) &&
        !shouldIgnorePortPoint({
          portPoint,
          ownerNodeIds: portPoint.ownerNodeIds,
          inputNodeById: this.inputNodeById,
        })
      ) {
        family.push(portPoint)
      }
    }

    let redistributed = redistributePortPointsOnSharedEdge({
      sharedEdge,
      portPoints: family,
    })

    // Preserve solitary crossings that avoid copper. Restore crowded layer
    // families only when every planned crossing satisfies clearance.
    const isPortPointClear = this.isPortPointClear.bind(this)
    if (isPortPointClear) {
      for (const z of portCountByLayer.keys()) {
        const layerFamily = redistributed.filter((point) => point.z === z)
        const originalPortPoints = layerFamily.map(
          (point) =>
            familyRaw.find(
              (candidate) => candidate.portPointId === point.portPointId,
            )!,
        )
        if (
          layerFamily.every((point) => isPortPointClear(point)) ||
          !originalPortPoints.every((point) =>
            isPortPointClear(point, {
              includeClearance:
                !this.input.preserveSolitaryPorts ||
                portCountByLayer.get(z) !== 1,
            }),
          )
        ) {
          continue
        }
        for (let index = 0; index < layerFamily.length; index++) {
          layerFamily[index]!.x = originalPortPoints[index]!.x
          layerFamily[index]!.y = originalPortPoints[index]!.y
        }
      }
    }
    if (this.input.getPortPointClearSpans) {
      redistributed = constrainPortPointsToClearSpans({
        sharedEdge,
        portPoints: redistributed,
        getClearSpans: this.input.getPortPointClearSpans,
        minimumSpacing: this.input.minimumPortSpacing ?? 0,
        fixedPortPoints: this.reservedPortPoints,
      })
    }
    this.mapOfOwnerPairToPortPoints.set(ownerPairKey, redistributed)
    if (this.input.getPortPointClearSpans) {
      // Later edges must also clear crossings already placed around a corner.
      // Shared ports keep the same position in both neighboring cells.
      const placed = new Map(
        familyRaw.map((point) => [point.portPointId, point]),
      )
      for (const point of redistributed) placed.set(point.portPointId, point)
      this.reservedPortPoints.push(...placed.values())
    }
  }

  rebuildNodes(): void {
    const redistributedPositions = new Map<string, { x: number; y: number }>()
    for (const points of this.mapOfOwnerPairToPortPoints.values()) {
      for (const p of points) {
        if (p.portPointId) {
          redistributedPositions.set(p.portPointId, { x: p.x, y: p.y })
        }
      }
    }

    const updatePortPointPosition = <
      T extends { portPointId?: string; x: number; y: number },
    >(
      portPoint: T,
    ): T => {
      if (
        portPoint.portPointId &&
        redistributedPositions.has(portPoint.portPointId)
      ) {
        const newPos = redistributedPositions.get(portPoint.portPointId)!
        return { ...portPoint, x: newPos.x, y: newPos.y }
      }
      return portPoint
    }

    this.redistributedNodes = this.input.nodeWithPortPoints.map((node) => ({
      ...node,
      portPoints: node.portPoints.map(updatePortPointPosition),
      portPointsInPairs: node.portPointsInPairs?.map(([start, end]) => [
        updatePortPointPosition(start),
        updatePortPointPosition(end),
      ]),
    }))
  }

  getOutput = () => this.redistributedNodes

  visualize(): GraphicsObject {
    return visualizeUniformPortDistribution({
      obstacles: this.input.obstacles,
      nodeWithPortPoints: this.input.nodeWithPortPoints,
      mapOfOwnerPairToPortPoints: this.mapOfOwnerPairToPortPoints,
      mapOfOwnerPairToSharedEdge: this.mapOfOwnerPairToSharedEdge,
      ownerPairsToProcess: this.ownerPairsToProcess,
      currentOwnerPairBeingProcessed: this.currentOwnerPairBeingProcessed,
      mapOfNodeIdToBounds: this.mapOfNodeIdToBounds,
    })
  }
}
