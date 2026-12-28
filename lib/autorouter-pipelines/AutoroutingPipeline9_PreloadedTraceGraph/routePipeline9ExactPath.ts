import { segmentToSegmentMinDistance } from "@tscircuit/math-utils"
import { PriorityQueue } from "lib/data-structures/PriorityQueue"
import type { Obstacle } from "lib/types"
import { getSegmentToObstacleDistance } from "lib/utils/getSegmentToObstacleDistance"
import type { Pipeline9Bounds } from "./pipeline9FixedRouteCopper"

type Point = { x: number; y: number }

export type Pipeline9ExactPathPoint = { x: number; y: number; z: number }

/** A wire of another net; the path keeps the trace clearance from it. */
export type Pipeline9ExactPathWire = {
  minTraceClearance?: number
  start: Point
  end: Point
  z: number
  width: number
}

/**
 * A via of any net. One of another net is copper on layers `minZ..maxZ`; one
 * of the path's own net only limits how close a new via may be drilled.
 */
export type Pipeline9ExactPathVia = {
  minTraceClearance?: number
  center: Point
  diameter: number
  minZ: number
  maxZ: number
  isSameNet: boolean
}

/**
 * A pad or keepout on `zLayers`. One of another net keeps traces away; a new
 * via keeps the via-to-pad clearance from pads of every net.
 */
export type Pipeline9ExactPathPad = {
  obstacle: Obstacle
  zLayers: number[]
  isSameNet: boolean
}

export type Pipeline9ExactPathProblem = {
  start: Pipeline9ExactPathPoint
  end: Pipeline9ExactPathPoint
  /** The path's centre line stays inside. Board-world mm (+X right, +Y up). */
  bounds: Pipeline9Bounds
  layerCount: number
  /** Layers the path may run on. A via is drilled through all layers. */
  zLayers: number[]
  traceWidth: number
  viaDiameter: number
  traceClearance: number
  viaToPadClearance: number
  /** Smallest centre distance (mm) of two separate vias of one net. */
  sameNetViaSpacing: number
  wires: Pipeline9ExactPathWire[]
  vias: Pipeline9ExactPathVia[]
  pads: Pipeline9ExactPathPad[]
}

type Keepout =
  | {
      start: Point
      end: Point
      distance: number
      /** A new via may sit exactly on a via of its own net. */
      allowsCoincidence: boolean
      obstacle?: undefined
    }
  | { obstacle: Obstacle; distance: number }

/** Between obstacles the grid is this fine; obstacle edges add their own lines. */
const GRID_STEP_MM = 0.05
/** Grid lines closer than this are merged. */
const MIN_GRID_LINE_GAP_MM = 0.004
/** Kept on top of every clearance so that rounding cannot violate it. */
const CLEARANCE_MARGIN_MM = 0.002
const KEEPOUT_BUCKET_MM = 0.25
/**
 * Bucket keys are `column * stride + row`. Rows stay within ±32768 buckets
 * (±8 m at 0.25 mm), far beyond any board, so every key is unique.
 */
const KEEPOUT_BUCKET_COLUMN_STRIDE = 65536
/** A layer change costs as much as this much trace. */
const VIA_COST_MM = 1
const MAX_EXPANDED_NODES = 600_000
const COINCIDENCE_MM = 1e-6

/** Keepouts in buckets, each stored wherever it can reach a path point. */
class Pipeline9ExactPathKeepoutIndex {
  private readonly buckets = new Map<number, Keepout[]>()

  private getBucketRange(bounds: Pipeline9Bounds): Pipeline9Bounds {
    return {
      minX: Math.floor(bounds.minX / KEEPOUT_BUCKET_MM),
      maxX: Math.floor(bounds.maxX / KEEPOUT_BUCKET_MM),
      minY: Math.floor(bounds.minY / KEEPOUT_BUCKET_MM),
      maxY: Math.floor(bounds.maxY / KEEPOUT_BUCKET_MM),
    }
  }

  add(keepout: Keepout): void {
    const extent = keepout.obstacle
      ? Math.hypot(keepout.obstacle.width, keepout.obstacle.height) / 2
      : 0
    const start = keepout.obstacle ? keepout.obstacle.center : keepout.start
    const end = keepout.obstacle ? keepout.obstacle.center : keepout.end
    const reach = extent + keepout.distance
    const range = this.getBucketRange({
      minX: Math.min(start.x, end.x) - reach,
      maxX: Math.max(start.x, end.x) + reach,
      minY: Math.min(start.y, end.y) - reach,
      maxY: Math.max(start.y, end.y) + reach,
    })
    for (let column = range.minX; column <= range.maxX; column++) {
      for (let row = range.minY; row <= range.maxY; row++) {
        const key = column * KEEPOUT_BUCKET_COLUMN_STRIDE + row
        const bucket = this.buckets.get(key)
        if (bucket) bucket.push(keepout)
        else this.buckets.set(key, [keepout])
      }
    }
  }

  /** True when the segment (a point when both ends coincide) clears every keepout. */
  isClear(start: Point, end: Point): boolean {
    const range = this.getBucketRange({
      minX: Math.min(start.x, end.x),
      maxX: Math.max(start.x, end.x),
      minY: Math.min(start.y, end.y),
      maxY: Math.max(start.y, end.y),
    })
    for (let column = range.minX; column <= range.maxX; column++) {
      for (let row = range.minY; row <= range.maxY; row++) {
        const bucket = this.buckets.get(
          column * KEEPOUT_BUCKET_COLUMN_STRIDE + row,
        )
        if (!bucket) continue
        for (const keepout of bucket) {
          if (keepout.obstacle) {
            const distance = getSegmentToObstacleDistance({
              start,
              end,
              obstacle: keepout.obstacle,
            })
            if (distance < keepout.distance) return false
            continue
          }
          const distance = segmentToSegmentMinDistance(
            start,
            end,
            keepout.start,
            keepout.end,
          )
          if (keepout.allowsCoincidence && distance < COINCIDENCE_MM) continue
          if (distance < keepout.distance) return false
        }
      }
    }
    return true
  }
}

/** What a trace on each layer, and a through via, must stay clear of. */
export type Pipeline9ExactPathKeepouts = {
  traceKeepoutsByZ: Pipeline9ExactPathKeepoutIndex[]
  viaKeepouts: Pipeline9ExactPathKeepoutIndex
}

/**
 * True when a polyline of the problem's trace keeps every clearance: wires
 * between points on one layer, a through via where the layer changes.
 */
export function isPipeline9ExactPathClear(
  path: Pipeline9ExactPathPoint[],
  { traceKeepoutsByZ, viaKeepouts }: Pipeline9ExactPathKeepouts,
): boolean {
  for (let pointIndex = 1; pointIndex < path.length; pointIndex++) {
    const start = path[pointIndex - 1]!
    const end = path[pointIndex]!
    const keepouts =
      start.z === end.z ? traceKeepoutsByZ[start.z]! : viaKeepouts
    if (!keepouts.isClear(start, end)) return false
  }
  return true
}

/** Use the same pairwise reaches for exact collisions and tight grid lanes. */
function getCopperReach(
  problem: Pipeline9ExactPathProblem,
  other: { minTraceClearance?: number },
): { traceReach: number; viaReach: number } {
  const gap = Math.max(problem.traceClearance, other.minTraceClearance ?? 0)
  return {
    traceReach: problem.traceWidth / 2 + gap + CLEARANCE_MARGIN_MM,
    viaReach: problem.viaDiameter / 2 + gap + CLEARANCE_MARGIN_MM,
  }
}

/**
 * Every obstacle of the problem with the distance the centre line of a trace,
 * or the centre of a via, must keep from it.
 */
export function createPipeline9ExactPathKeepouts(
  problem: Pipeline9ExactPathProblem,
): Pipeline9ExactPathKeepouts {
  const traceKeepoutsByZ = Array.from(
    { length: problem.layerCount },
    () => new Pipeline9ExactPathKeepoutIndex(),
  )
  const viaKeepouts = new Pipeline9ExactPathKeepoutIndex()
  for (const wire of problem.wires) {
    const { traceReach, viaReach } = getCopperReach(problem, wire)
    const shape = { start: wire.start, end: wire.end, allowsCoincidence: false }
    traceKeepoutsByZ[wire.z]!.add({
      ...shape,
      distance: wire.width / 2 + traceReach,
    })
    viaKeepouts.add({ ...shape, distance: wire.width / 2 + viaReach })
  }
  for (const via of problem.vias) {
    const { traceReach, viaReach } = getCopperReach(problem, via)
    const shape = { start: via.center, end: via.center }
    viaKeepouts.add({
      ...shape,
      allowsCoincidence: via.isSameNet,
      distance: via.isSameNet
        ? problem.sameNetViaSpacing
        : via.diameter / 2 + viaReach,
    })
    if (via.isSameNet) continue
    for (let z = via.minZ; z <= via.maxZ; z++) {
      traceKeepoutsByZ[z]!.add({
        ...shape,
        allowsCoincidence: false,
        distance: via.diameter / 2 + traceReach,
      })
    }
  }
  for (const pad of problem.pads) {
    viaKeepouts.add({
      obstacle: pad.obstacle,
      distance:
        problem.viaDiameter / 2 +
        problem.viaToPadClearance +
        CLEARANCE_MARGIN_MM,
    })
    if (pad.isSameNet) continue
    const { traceReach } = getCopperReach(problem, pad.obstacle)
    for (const z of pad.zLayers) {
      traceKeepoutsByZ[z]!.add({ obstacle: pad.obstacle, distance: traceReach })
    }
  }
  return { traceKeepoutsByZ, viaKeepouts }
}

/** Half the extent of a pad along one axis, in mm. */
function getPadHalfSize(obstacle: Obstacle, axis: "x" | "y"): number {
  const { width, height, ccwRotationDegrees, shape } = obstacle
  if (shape === "circle") return width / 2
  const rotation = ccwRotationDegrees ?? 0
  // A pad at an odd angle stays inside the circle through its corners.
  if (rotation % 90 !== 0) return Math.hypot(width, height) / 2
  const isTurned = Math.abs(rotation % 180) === 90
  return ((axis === "x") !== isTurned ? width : height) / 2
}

/**
 * Grid lines along one axis: an even fill, the lines on which a trace or a
 * via runs at exactly its clearance from each pad, via and axis-parallel
 * wire, the lines midway between pads a via barely fits between, and the
 * lines through both path ends. A gap just wide enough for a trace or a via
 * is passable only on such a line.
 */
function getGridLines(
  problem: Pipeline9ExactPathProblem,
  axis: "x" | "y",
): number[] {
  const min = axis === "x" ? problem.bounds.minX : problem.bounds.minY
  const max = axis === "x" ? problem.bounds.maxX : problem.bounds.maxY
  const viaPadReach =
    problem.viaDiameter / 2 + problem.viaToPadClearance + CLEARANCE_MARGIN_MM
  const lines: number[] = []
  for (let line = min; line <= max; line += GRID_STEP_MM) lines.push(line)
  const padHalfSizes = problem.pads.map((pad) =>
    getPadHalfSize(pad.obstacle, axis),
  )
  for (const [padIndex, pad] of problem.pads.entries()) {
    const { traceReach } = getCopperReach(problem, pad.obstacle)
    const halfSize = padHalfSizes[padIndex]!
    const center = pad.obstacle.center[axis]
    lines.push(
      center - (halfSize + traceReach),
      center + (halfSize + traceReach),
      center - (halfSize + viaPadReach),
      center + (halfSize + viaPadReach),
    )
    // A via between pads that leave it almost no slack fits only midway.
    for (let otherIndex = 0; otherIndex < padIndex; otherIndex++) {
      const otherCenter = problem.pads[otherIndex]!.obstacle.center[axis]
      const viaRoom =
        Math.abs(center - otherCenter) - halfSize - padHalfSizes[otherIndex]!
      if (viaRoom > 0 && viaRoom < 2 * (viaPadReach + GRID_STEP_MM)) {
        lines.push((center + otherCenter) / 2)
      }
    }
  }
  for (const via of problem.vias) {
    const { traceReach, viaReach } = getCopperReach(problem, via)
    const center = via.center[axis]
    const traceLineReach = via.diameter / 2 + traceReach
    const viaLineReach = via.diameter / 2 + viaReach
    lines.push(
      center - traceLineReach,
      center + traceLineReach,
      center - viaLineReach,
      center + viaLineReach,
    )
  }
  for (const wire of problem.wires) {
    const { traceReach, viaReach } = getCopperReach(problem, wire)
    if (Math.abs(wire.start[axis] - wire.end[axis]) > 1e-6) continue
    const center = wire.start[axis]
    const traceLineReach = wire.width / 2 + traceReach
    const viaLineReach = wire.width / 2 + viaReach
    lines.push(
      center - traceLineReach,
      center + traceLineReach,
      center - viaLineReach,
      center + viaLineReach,
    )
  }
  const endLines = [problem.start[axis], problem.end[axis]]
  const freeLines = lines
    .filter(
      (line) =>
        line >= min &&
        line <= max &&
        endLines.every(
          (endLine) => Math.abs(line - endLine) >= MIN_GRID_LINE_GAP_MM,
        ),
    )
    .sort((left, right) => left - right)
  const mergedLines: number[] = []
  for (const line of freeLines) {
    const previousLine = mergedLines[mergedLines.length - 1]
    if (
      previousLine === undefined ||
      line - previousLine >= MIN_GRID_LINE_GAP_MM
    ) {
      mergedLines.push(line)
    }
  }
  return [...new Set([...mergedLines, ...endLines])].sort(
    (left, right) => left - right,
  )
}

/**
 * Replaces runs of grid steps on one layer by the longest straight segments
 * that still clear every keepout.
 */
function straightenPath(
  path: Pipeline9ExactPathPoint[],
  traceKeepoutsByZ: Pipeline9ExactPathKeepoutIndex[],
): Pipeline9ExactPathPoint[] {
  const straightPath: Pipeline9ExactPathPoint[] = [path[0]!]
  let anchorIndex = 0
  while (anchorIndex < path.length - 1) {
    const anchor = path[anchorIndex]!
    let nextIndex = anchorIndex + 1
    for (
      let candidateIndex = anchorIndex + 2;
      candidateIndex < path.length && path[candidateIndex]!.z === anchor.z;
      candidateIndex++
    ) {
      if (traceKeepoutsByZ[anchor.z]!.isClear(anchor, path[candidateIndex]!)) {
        nextIndex = candidateIndex
      }
    }
    straightPath.push(path[nextIndex]!)
    anchorIndex = nextIndex
  }
  return straightPath
}

/** A grid node to reach and the step that reaches it. */
type SearchStep = { node: number; nextNode: number; stepCost: number }

/**
 * A* search over the grid lines of one problem. A node is a grid point on
 * one layer, numbered `z * layerNodeCount + column * rowCount + row`.
 */
class ExactPathSearch {
  private readonly xs: number[]
  private readonly ys: number[]
  private readonly columnCount: number
  private readonly rowCount: number
  private readonly layerNodeCount: number
  private readonly startNode: number
  private readonly endNode: number
  private readonly endPoint: Pipeline9ExactPathPoint
  /** Per trace node and per via site: 0 unknown, 1 clear, 2 blocked. */
  private readonly traceState: Uint8Array
  private readonly viaState: Uint8Array
  private readonly costs: Float64Array
  private readonly previousNodes: Int32Array
  private readonly isExpanded: Uint8Array
  private readonly queue = new PriorityQueue<{ f: number; node: number }>(
    [],
    Number.POSITIVE_INFINITY,
  )

  constructor(
    private readonly problem: Pipeline9ExactPathProblem,
    private readonly keepouts: Pipeline9ExactPathKeepouts,
  ) {
    this.xs = getGridLines(problem, "x")
    this.ys = getGridLines(problem, "y")
    this.columnCount = this.xs.length
    this.rowCount = this.ys.length
    this.layerNodeCount = this.columnCount * this.rowCount
    const nodeCount = this.layerNodeCount * problem.layerCount
    this.startNode =
      problem.start.z * this.layerNodeCount +
      this.xs.indexOf(problem.start.x) * this.rowCount +
      this.ys.indexOf(problem.start.y)
    this.endNode =
      problem.end.z * this.layerNodeCount +
      this.xs.indexOf(problem.end.x) * this.rowCount +
      this.ys.indexOf(problem.end.y)
    this.endPoint = this.getPoint(this.endNode)
    this.traceState = new Uint8Array(nodeCount)
    this.viaState = new Uint8Array(this.layerNodeCount)
    this.costs = new Float64Array(nodeCount).fill(Number.POSITIVE_INFINITY)
    this.previousNodes = new Int32Array(nodeCount).fill(-1)
    this.isExpanded = new Uint8Array(nodeCount)
  }

  private getPoint(node: number): Pipeline9ExactPathPoint {
    const layerNode = node % this.layerNodeCount
    return {
      x: this.xs[Math.floor(layerNode / this.rowCount)]!,
      y: this.ys[layerNode % this.rowCount]!,
      z: Math.floor(node / this.layerNodeCount),
    }
  }

  private isTraceNodeClear(node: number): boolean {
    if (this.traceState[node] === 0) {
      const point = this.getPoint(node)
      this.traceState[node] = this.keepouts.traceKeepoutsByZ[point.z]!.isClear(
        point,
        point,
      )
        ? 1
        : 2
    }
    return this.traceState[node] === 1
  }

  private isViaNodeClear(layerNode: number): boolean {
    if (this.viaState[layerNode] === 0) {
      const point = this.getPoint(layerNode)
      this.viaState[layerNode] = this.keepouts.viaKeepouts.isClear(point, point)
        ? 1
        : 2
    }
    return this.viaState[layerNode] === 1
  }

  /** Straight-line length to the end plus a via when the layer differs. */
  private getRemainingCost(point: Pipeline9ExactPathPoint): number {
    return (
      Math.hypot(point.x - this.endPoint.x, point.y - this.endPoint.y) +
      (point.z === this.endPoint.z ? 0 : VIA_COST_MM)
    )
  }

  private visit({ node, nextNode, stepCost }: SearchStep): void {
    const nextCost = this.costs[node]! + stepCost
    if (nextCost >= this.costs[nextNode]!) return
    this.costs[nextNode] = nextCost
    this.previousNodes[nextNode] = node
    this.queue.enqueue({
      f: nextCost + this.getRemainingCost(this.getPoint(nextNode)),
      node: nextNode,
    })
  }

  /** Queues the grid neighbours on the node's layer and its via targets. */
  private expand(node: number): void {
    const { traceKeepoutsByZ } = this.keepouts
    const point = this.getPoint(node)
    const layerNode = node % this.layerNodeCount
    const column = Math.floor(layerNode / this.rowCount)
    const row = layerNode % this.rowCount
    for (let columnStep = -1; columnStep <= 1; columnStep++) {
      for (let rowStep = -1; rowStep <= 1; rowStep++) {
        const nextColumn = column + columnStep
        const nextRow = row + rowStep
        if (
          (columnStep === 0 && rowStep === 0) ||
          nextColumn < 0 ||
          nextColumn >= this.columnCount ||
          nextRow < 0 ||
          nextRow >= this.rowCount
        ) {
          continue
        }
        const nextNode =
          point.z * this.layerNodeCount + nextColumn * this.rowCount + nextRow
        if (this.isExpanded[nextNode] || !this.isTraceNodeClear(nextNode)) {
          continue
        }
        const nextPoint = this.getPoint(nextNode)
        if (!traceKeepoutsByZ[point.z]!.isClear(point, nextPoint)) continue
        this.visit({
          node,
          nextNode,
          stepCost: Math.hypot(nextPoint.x - point.x, nextPoint.y - point.y),
        })
      }
    }
    if (!this.isViaNodeClear(layerNode)) return
    for (const z of this.problem.zLayers) {
      const nextNode = z * this.layerNodeCount + layerNode
      if (
        z === point.z ||
        this.isExpanded[nextNode] ||
        !this.isTraceNodeClear(nextNode)
      )
        continue
      this.visit({ node, nextNode, stepCost: VIA_COST_MM })
    }
  }

  /** The shortest path, or undefined when the grid holds none. */
  run(): Pipeline9ExactPathPoint[] | undefined {
    const { startNode, endNode } = this
    if (!this.isTraceNodeClear(startNode) || !this.isTraceNodeClear(endNode)) {
      return undefined
    }
    this.costs[startNode] = 0
    this.queue.enqueue({
      f: this.getRemainingCost(this.problem.start),
      node: startNode,
    })
    let expandedNodeCount = 0
    while (!this.queue.isEmpty() && expandedNodeCount < MAX_EXPANDED_NODES) {
      const { node } = this.queue.dequeue()!
      if (this.isExpanded[node]) continue
      this.isExpanded[node] = 1
      expandedNodeCount++
      if (node === endNode) break
      this.expand(node)
    }
    if (!this.isExpanded[endNode]) return undefined

    const path: Pipeline9ExactPathPoint[] = []
    for (let node = endNode; node !== -1; node = this.previousNodes[node]!) {
      path.push(this.getPoint(node))
    }
    return straightenPath(path.reverse(), this.keepouts.traceKeepoutsByZ)
  }
}

/**
 * Shortest path for one trace from `start` to `end` that keeps every
 * clearance of the problem exactly, or undefined when the grid holds none.
 *
 * The search runs on a grid whose lines follow the obstacles (see
 * `getGridLines`), with straight and diagonal steps between neighbouring
 * lines and through vias at grid points. Every step and every via is tested
 * against the true obstacle shapes, so a returned path never relies on the
 * grid's resolution. A through via is tested on all layers.
 */
export function routePipeline9ExactPath(
  problem: Pipeline9ExactPathProblem,
  keepouts: Pipeline9ExactPathKeepouts = createPipeline9ExactPathKeepouts(
    problem,
  ),
): Pipeline9ExactPathPoint[] | undefined {
  return new ExactPathSearch(problem, keepouts).run()
}
