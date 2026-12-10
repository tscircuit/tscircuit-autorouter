import { BaseSolver } from "@tscircuit/solver-utils"
import type { GraphicsObject } from "graphics-debug"
import type { CapacityMeshNode } from "lib/types"
import { createRectFromCapacityNode } from "lib/utils/createRectFromCapacityNode"
import { prepareTopologyMergingInput } from "./topology-merging-input"
import {
  createTopologyMergingOutputNodes,
  type TopologyMergingOutputProvenance,
  validateTopologyMergingOutput,
} from "./topology-merging-output"
import {
  compactTopologyMergingRegions,
  getCanonicalCoordinates,
  getHorizontalMergeBucketKey,
  getLayerTopologiesForCoveredNodes,
  restoreAuthoritativeTargetRegions,
} from "./topology-merging-regions"
import { TOPOLOGY_MERGING_EPSILON } from "./topology-merging-types"
import type {
  HorizontalTopologyMergingBucketKey,
  PreparedTopologyMergingNode,
  TopologyMergingLayerTopology,
  TopologyMergingRegion,
  TopologyMergingSolverParams,
} from "./topology-merging-types"

export type {
  TopologyMergingNodeGroup,
  TopologyMergingSolverParams,
} from "./topology-merging-types"

const WORKING_NODE_RELEASE_THRESHOLD = 50_000

type TopologyMergingSourceSetKey = string
type MinY = TopologyMergingRegion["bounds"]["minY"]
type MaxY = TopologyMergingRegion["bounds"]["maxY"]
type LayerTopologySelection = ReturnType<
  typeof getLayerTopologiesForCoveredNodes
>
type IndexedPreparedNode = {
  preparedNode: PreparedTopologyMergingNode
  preparedIndex: number
}
type HorizontalBucketKeyCache = {
  lastMinY: number
  lastMaxY: number
  lastKey: HorizontalTopologyMergingBucketKey
  keysByMinY?: Map<MinY, Map<MaxY, HorizontalTopologyMergingBucketKey>>
}

function compareIndexedNodesByMinY(
  a: IndexedPreparedNode,
  b: IndexedPreparedNode,
): number {
  return (
    a.preparedNode.bounds.minY - b.preparedNode.bounds.minY ||
    a.preparedIndex - b.preparedIndex
  )
}

function insertSortedByMinY(
  list: IndexedPreparedNode[],
  entry: IndexedPreparedNode,
): void {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (compareIndexedNodesByMinY(list[mid]!, entry) <= 0) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  list.splice(lo, 0, entry)
}

function areSortedStringArraysEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export class TopologyMergingSolver extends BaseSolver {
  private readonly preparedNodes: PreparedTopologyMergingNode[]
  private readonly preparedNodesByMinX: IndexedPreparedNode[]
  private readonly activeXNodes: IndexedPreparedNode[] = []
  private readonly singleNodeLayerTopologies: Array<
    LayerTopologySelection | undefined
  >
  private yValuesBuffer = new Float64Array(0)
  private nextMinXNodeIndex = 0
  private readonly preparedNodeBySourceKey: Map<
    string,
    PreparedTopologyMergingNode
  >
  private readonly outputProvenance: TopologyMergingOutputProvenance = {
    groupIndexesByNodeId: new Map<string, number[]>(),
    sourceKeysByNodeId: new Map<string, string[]>(),
  }
  private readonly xCoordinates: number[]
  private readonly atomicRegions: TopologyMergingRegion[] = []
  private horizontalRegionByBucket = new Map<
    HorizontalTopologyMergingBucketKey,
    TopologyMergingRegion
  >()
  private layerTopologiesBySources = new Map<
    TopologyMergingSourceSetKey,
    LayerTopologySelection
  >()
  private readonly horizontalBucketKeysByTopology = new WeakMap<
    TopologyMergingLayerTopology,
    HorizontalBucketKeyCache
  >()
  private readonly overruledTargetSourceKeys = new Set<string>()
  private outputNodes: CapacityMeshNode[] = []
  private currentXIndex = 0

  constructor(public readonly inputProblem: TopologyMergingSolverParams) {
    super()

    const { preparedNodes, preparedNodeBySourceKey } =
      prepareTopologyMergingInput(inputProblem)
    this.preparedNodes = preparedNodes
    this.singleNodeLayerTopologies = new Array<
      LayerTopologySelection | undefined
    >(preparedNodes.length)
    this.preparedNodeBySourceKey = preparedNodeBySourceKey
    this.preparedNodesByMinX = preparedNodes
      .map((preparedNode, preparedIndex) => ({ preparedNode, preparedIndex }))
      .sort(
        (a, b) =>
          a.preparedNode.bounds.minX - b.preparedNode.bounds.minX ||
          a.preparedIndex - b.preparedIndex,
      )
    const xValues = new Array<number>(preparedNodes.length * 2)
    for (let i = 0; i < preparedNodes.length; i++) {
      const { bounds } = preparedNodes[i]!
      xValues[i * 2] = bounds.minX
      xValues[i * 2 + 1] = bounds.maxX
    }
    this.xCoordinates = getCanonicalCoordinates(xValues)
    this.MAX_ITERATIONS = Math.max(100_000, this.xCoordinates.length + 10)
    this.stats = {
      inputNodeCount: this.preparedNodes.length,
      xSlabCount: Math.max(0, this.xCoordinates.length - 1),
      processedXSlabCount: 0,
      atomicRegionCount: 0,
      outputNodeCount: 0,
    }
  }

  override getConstructorParams(): [TopologyMergingSolverParams] {
    return [this.inputProblem]
  }

  override _step(): void {
    if (this.inputProblem.nodeGroups.length === 1) {
      this.completePassthroughTopology()
      return
    }

    if (this.currentXIndex < this.xCoordinates.length - 1) {
      this.processCurrentXSlab()
      this.currentXIndex += 1
      this.stats.processedXSlabCount = this.currentXIndex
      this.stats.atomicRegionCount = this.atomicRegions.length
      return
    }

    const topologyRegions = restoreAuthoritativeTargetRegions({
      regions: this.atomicRegions,
      preparedNodeBySourceKey: this.preparedNodeBySourceKey,
      overruledTargetSourceKeys: this.overruledTargetSourceKeys,
    })
    const compactedRegions = compactTopologyMergingRegions(topologyRegions)
    this.outputNodes = createTopologyMergingOutputNodes({
      regions: compactedRegions,
      preparedNodeBySourceKey: this.preparedNodeBySourceKey,
      nodeGroups: this.inputProblem.nodeGroups,
      provenance: this.outputProvenance,
    })
    validateTopologyMergingOutput({
      nodes: this.outputNodes,
      preparedNodeBySourceKey: this.preparedNodeBySourceKey,
      provenance: this.outputProvenance,
    })
    this.stats.outputNodeCount = this.outputNodes.length
    this.stats.compactedRegionCount = compactedRegions.length
    this.releaseTopologyScratch()
    this.solved = true
  }

  override getOutput(): CapacityMeshNode[] {
    if (!this.solved) {
      throw new Error(
        "TopologyMergingSolver: getOutput() called before the solver completed",
      )
    }

    return this.outputNodes
  }

  computeProgress(): number {
    const slabCount = Math.max(1, this.xCoordinates.length - 1)
    if (this.solved) return 1
    return Math.min(0.99, this.currentXIndex / slabCount)
  }

  override visualize(): GraphicsObject {
    const nodes = this.solved
      ? this.outputNodes
      : createTopologyMergingOutputNodes({
          regions: this.atomicRegions,
          preparedNodeBySourceKey: this.preparedNodeBySourceKey,
          nodeGroups: this.inputProblem.nodeGroups,
          provenance: this.outputProvenance,
          preserveSourceIds: false,
        })

    return {
      title: `Topology Merging: ${nodes.length} refined regions`,
      coordinateSystem: "cartesian",
      rects: nodes.map((node) => {
        const rect = createRectFromCapacityNode(node, {
          rectMargin: 0.01,
          zOffset: 0.02,
        })
        return {
          ...rect,
          label: `${node.capacityMeshNodeId}\navailableZ: ${node.availableZ.join(",")}\ncomponent: ${node._isComponentTopologyNode ? "yes" : "no"}`,
        }
      }),
      lines: [],
      points: [],
      circles: [],
      texts: [],
    }
  }

  private completePassthroughTopology(): void {
    const passthroughGroup = this.inputProblem.nodeGroups[0]!
    this.outputNodes = passthroughGroup.nodes
    for (const node of this.outputNodes) {
      this.outputProvenance.groupIndexesByNodeId.set(
        node.capacityMeshNodeId,
        [0],
      )
      this.outputProvenance.sourceKeysByNodeId.set(node.capacityMeshNodeId, [
        `${passthroughGroup.groupId}:${node.capacityMeshNodeId}`,
      ])
    }
    this.stats.processedXSlabCount = this.stats.xSlabCount
    this.stats.atomicRegionCount = 0
    this.stats.compactedRegionCount = 0
    this.stats.outputNodeCount = this.outputNodes.length
    this.stats.passthroughNodeCount = this.outputNodes.length
    this.releaseTopologyScratch()
    this.solved = true
  }

  private releaseTopologyScratch(): void {
    this.layerTopologiesBySources.clear()
    // Keep small meshes on their existing garbage-collection schedule.
    const workingNodeCount =
      this.preparedNodes.length + this.atomicRegions.length
    if (workingNodeCount < WORKING_NODE_RELEASE_THRESHOLD) return

    // Completed solvers stay attached to the pipeline. Keep the validated
    // output, original constructor input and stats; release temporary indexes.
    this.preparedNodes.length = 0
    this.preparedNodesByMinX.length = 0
    this.activeXNodes.length = 0
    this.singleNodeLayerTopologies.length = 0
    this.yValuesBuffer = new Float64Array(0)
    this.preparedNodeBySourceKey.clear()
    this.xCoordinates.length = 0
    this.atomicRegions.length = 0
    this.horizontalRegionByBucket.clear()
    this.overruledTargetSourceKeys.clear()
    this.outputProvenance.groupIndexesByNodeId.clear()
    this.outputProvenance.sourceKeysByNodeId.clear()
  }

  private processCurrentXSlab(): void {
    const minX = this.xCoordinates[this.currentXIndex]!
    const maxX = this.xCoordinates[this.currentXIndex + 1]!
    if (maxX - minX <= TOPOLOGY_MERGING_EPSILON) return

    const x = (minX + maxX) / 2
    const xMaxBound = x + TOPOLOGY_MERGING_EPSILON
    const xMinBound = x - TOPOLOGY_MERGING_EPSILON
    let activeXWriteIndex = 0
    for (let i = 0; i < this.activeXNodes.length; i++) {
      const entry = this.activeXNodes[i]!
      if (entry.preparedNode.bounds.maxX >= xMinBound) {
        this.activeXNodes[activeXWriteIndex++] = entry
      }
    }
    this.activeXNodes.length = activeXWriteIndex

    const enteringNodes: IndexedPreparedNode[] = []
    while (
      this.nextMinXNodeIndex < this.preparedNodesByMinX.length &&
      this.preparedNodesByMinX[this.nextMinXNodeIndex]!.preparedNode.bounds
        .minX <= xMaxBound
    ) {
      const entry = this.preparedNodesByMinX[this.nextMinXNodeIndex]!
      this.nextMinXNodeIndex += 1
      if (entry.preparedNode.bounds.maxX >= xMinBound) {
        enteringNodes.push(entry)
      }
    }
    if (enteringNodes.length > 0) {
      if (enteringNodes.length <= 8) {
        for (let i = 0; i < enteringNodes.length; i++) {
          insertSortedByMinY(this.activeXNodes, enteringNodes[i]!)
        }
      } else {
        for (let i = 0; i < enteringNodes.length; i++) {
          this.activeXNodes.push(enteringNodes[i]!)
        }
        this.activeXNodes.sort(compareIndexedNodesByMinY)
      }
    }

    const nextHorizontalRegionByBucket = new Map<
      HorizontalTopologyMergingBucketKey,
      TopologyMergingRegion
    >()
    const nextLayerTopologiesBySources = new Map<
      TopologyMergingSourceSetKey,
      LayerTopologySelection
    >()

    if (this.activeXNodes.length === 0) {
      this.horizontalRegionByBucket = nextHorizontalRegionByBucket
      this.layerTopologiesBySources = nextLayerTopologiesBySources
      return
    }

    const yValueCount = this.activeXNodes.length * 2
    if (this.yValuesBuffer.length < yValueCount) {
      this.yValuesBuffer = new Float64Array(yValueCount)
    }
    const yValues = this.yValuesBuffer.subarray(0, yValueCount)
    for (let i = 0; i < this.activeXNodes.length; i++) {
      const { bounds } = this.activeXNodes[i]!.preparedNode
      yValues[i * 2] = bounds.minY
      yValues[i * 2 + 1] = bounds.maxY
    }
    yValues.sort()
    const yCoordinates: number[] = []
    let previousY = Number.NEGATIVE_INFINITY
    for (let i = 0; i < yValueCount; i++) {
      const value = yValues[i]!
      if (
        yCoordinates.length === 0 ||
        Math.abs(value - previousY) > TOPOLOGY_MERGING_EPSILON
      ) {
        yCoordinates.push(value)
        previousY = value
      }
    }

    const activeXNodesByMinY = this.activeXNodes
    const activeYNodes: IndexedPreparedNode[] = []
    let nextMinYNodeIndex = 0

    for (let yIndex = 0; yIndex < yCoordinates.length - 1; yIndex++) {
      const minY = yCoordinates[yIndex]!
      const maxY = yCoordinates[yIndex + 1]!
      if (maxY - minY <= TOPOLOGY_MERGING_EPSILON) continue

      const y = (minY + maxY) / 2
      const yMaxBound = y + TOPOLOGY_MERGING_EPSILON
      const yMinBound = y - TOPOLOGY_MERGING_EPSILON
      while (
        nextMinYNodeIndex < activeXNodesByMinY.length &&
        activeXNodesByMinY[nextMinYNodeIndex]!.preparedNode.bounds.minY <=
          yMaxBound
      ) {
        activeYNodes.push(activeXNodesByMinY[nextMinYNodeIndex]!)
        nextMinYNodeIndex += 1
      }
      let activeYWriteIndex = 0
      for (let i = 0; i < activeYNodes.length; i++) {
        const entry = activeYNodes[i]!
        if (entry.preparedNode.bounds.maxY >= yMinBound) {
          activeYNodes[activeYWriteIndex++] = entry
        }
      }
      activeYNodes.length = activeYWriteIndex
      if (activeYNodes.length === 0) continue

      let layerTopologySelection: LayerTopologySelection | undefined
      if (activeYNodes.length === 1) {
        const singleEntry = activeYNodes[0]!
        layerTopologySelection =
          this.singleNodeLayerTopologies[singleEntry.preparedIndex]
        if (!layerTopologySelection) {
          layerTopologySelection = getLayerTopologiesForCoveredNodes({
            coveringNodes: [singleEntry.preparedNode],
            nodeGroups: this.inputProblem.nodeGroups,
            layerCount: this.inputProblem.layerCount,
            allowBlindAndBuriedVias: this.inputProblem.allowBlindAndBuriedVias,
          })
          this.singleNodeLayerTopologies[singleEntry.preparedIndex] =
            layerTopologySelection
        }
      } else {
        let sourceSetKey: TopologyMergingSourceSetKey
        if (activeYNodes.length === 2) {
          const a = activeYNodes[0]!.preparedIndex
          const b = activeYNodes[1]!.preparedIndex
          sourceSetKey = a < b ? `${a},${b}` : `${b},${a}`
        } else {
          const indexes = new Array<number>(activeYNodes.length)
          for (let i = 0; i < activeYNodes.length; i++) {
            indexes[i] = activeYNodes[i]!.preparedIndex
          }
          indexes.sort((a, b) => a - b)
          sourceSetKey = indexes.join(",")
        }
        // Neighboring X slabs often cover the same source nodes. Keep only
        // the current and previous slab's pure layer selections.
        layerTopologySelection =
          nextLayerTopologiesBySources.get(sourceSetKey) ??
          this.layerTopologiesBySources.get(sourceSetKey)
        if (!layerTopologySelection) {
          const coveringNodes = new Array<PreparedTopologyMergingNode>(
            activeYNodes.length,
          )
          for (let i = 0; i < activeYNodes.length; i++) {
            coveringNodes[i] = activeYNodes[i]!.preparedNode
          }
          layerTopologySelection = getLayerTopologiesForCoveredNodes({
            coveringNodes,
            nodeGroups: this.inputProblem.nodeGroups,
            layerCount: this.inputProblem.layerCount,
            allowBlindAndBuriedVias: this.inputProblem.allowBlindAndBuriedVias,
          })
        }
        nextLayerTopologiesBySources.set(sourceSetKey, layerTopologySelection)
      }

      const { layerTopologies, overruledTargetSourceKeys } =
        layerTopologySelection
      for (let i = 0; i < overruledTargetSourceKeys.length; i++) {
        this.overruledTargetSourceKeys.add(overruledTargetSourceKeys[i]!)
      }
      for (let i = 0; i < layerTopologies.length; i++) {
        const layerTopology = layerTopologies[i]!
        const bucketKey = this.getCachedHorizontalBucketKey(
          layerTopology,
          minY,
          maxY,
        )
        const previousRegion =
          nextHorizontalRegionByBucket.get(bucketKey) ??
          this.horizontalRegionByBucket.get(bucketKey)
        // Perform the existing first horizontal compaction as slabs arrive.
        // Layer signatures must match; keep the same combined provenance.
        if (
          previousRegion &&
          Math.abs(previousRegion.bounds.maxX - minX) <=
            TOPOLOGY_MERGING_EPSILON
        ) {
          if (
            previousRegion.sourceKeys !== layerTopology.sourceKeys &&
            !areSortedStringArraysEqual(
              previousRegion.sourceKeys,
              layerTopology.sourceKeys,
            )
          ) {
            previousRegion.sourceKeys = [
              ...new Set([
                ...previousRegion.sourceKeys,
                ...layerTopology.sourceKeys,
              ]),
            ].sort()
          }
          previousRegion.bounds.maxX = maxX
          nextHorizontalRegionByBucket.set(bucketKey, previousRegion)
        } else {
          const region: TopologyMergingRegion = {
            bounds: { minX, maxX, minY, maxY },
            availableZ: layerTopology.availableZ,
            sourceKeys: layerTopology.sourceKeys,
            topologyMode: layerTopology.topologyMode,
            topologySignature: layerTopology.topologySignature,
          }
          this.atomicRegions.push(region)
          nextHorizontalRegionByBucket.set(bucketKey, region)
        }
      }
    }
    this.horizontalRegionByBucket = nextHorizontalRegionByBucket
    this.layerTopologiesBySources = nextLayerTopologiesBySources
  }

  private getCachedHorizontalBucketKey(
    layerTopology: TopologyMergingLayerTopology,
    minY: number,
    maxY: number,
  ): HorizontalTopologyMergingBucketKey {
    const cache = this.horizontalBucketKeysByTopology.get(layerTopology)
    if (cache) {
      if (cache.lastMinY === minY && cache.lastMaxY === maxY) {
        return cache.lastKey
      }
      let keysByMinY = cache.keysByMinY
      if (!keysByMinY) {
        keysByMinY = new Map()
        const initialMaxMap = new Map<
          MaxY,
          HorizontalTopologyMergingBucketKey
        >()
        initialMaxMap.set(cache.lastMaxY, cache.lastKey)
        keysByMinY.set(cache.lastMinY, initialMaxMap)
        cache.keysByMinY = keysByMinY
      }
      let keysByMaxY = keysByMinY.get(minY)
      if (!keysByMaxY) {
        keysByMaxY = new Map()
        keysByMinY.set(minY, keysByMaxY)
      }
      const cachedBucketKey = keysByMaxY.get(maxY)
      if (cachedBucketKey !== undefined) {
        cache.lastMinY = minY
        cache.lastMaxY = maxY
        cache.lastKey = cachedBucketKey
        return cachedBucketKey
      }
      const bucketKey = getHorizontalMergeBucketKey({
        bounds: { minX: 0, maxX: 0, minY, maxY },
        availableZ: layerTopology.availableZ,
        sourceKeys: layerTopology.sourceKeys,
        topologyMode: layerTopology.topologyMode,
        topologySignature: layerTopology.topologySignature,
      })
      keysByMaxY.set(maxY, bucketKey)
      cache.lastMinY = minY
      cache.lastMaxY = maxY
      cache.lastKey = bucketKey
      return bucketKey
    }

    // Slab selections are immutable. Reuse the exact serialized key while
    // weak ownership releases keys for selections no longer in the slab cache.
    const bucketKey = getHorizontalMergeBucketKey({
      bounds: { minX: 0, maxX: 0, minY, maxY },
      availableZ: layerTopology.availableZ,
      sourceKeys: layerTopology.sourceKeys,
      topologyMode: layerTopology.topologyMode,
      topologySignature: layerTopology.topologySignature,
    })
    this.horizontalBucketKeysByTopology.set(layerTopology, {
      lastMinY: minY,
      lastMaxY: maxY,
      lastKey: bucketKey,
    })
    return bucketKey
  }
}
