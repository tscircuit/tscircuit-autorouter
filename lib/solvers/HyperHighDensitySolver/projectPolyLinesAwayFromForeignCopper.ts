import type { AnyCircuitElement } from "circuit-json"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { getViaLayers } from "high-density-repair03/lib"
import type { Obstacle } from "lib/types"
import type { NodeWithPortPoints } from "lib/types/high-density-types"
import {
  compileTraceClearanceObstacle,
  getTraceObstacleClearance,
  type IndexedObstacle,
} from "lib/utils/autorouting-drc/createTraceObstacleClearanceEvaluator"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { type LayerName, mapZToLayerName } from "lib/utils/mapZToLayerName"
import type {
  MHPoint2,
  PolyLine2,
} from "../HighDensitySolver/MultiHeadPolyLineIntraNodeSolver/types2"
import {
  filterNearbyIntraNodeObstacles,
  isRepresentablePadOrHoleObstacle,
  withMaterializedPadMetadata,
} from "./evaluateIntraNodeBoardCopperDrc"
import { getObstacleRouteConnectivity } from "./getObstacleRouteConnectivity"

type CompiledCircuitObstacle = Extract<
  AnyCircuitElement,
  { type: "pcb_smtpad" | "pcb_plated_hole" | "pcb_hole" }
>

export type Bounds2D = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export type CoordinateFrame = {
  center: { x: number; y: number }
  coordinateScale: number
}

export type ObstacleProjectionContext = {
  frame: CoordinateFrame
  physicalBounds: Bounds2D
  layerCount: number
  allowBlindAndBuriedVias: boolean
  viaDiameter: number
  boardTraceThickness: number
  boardTraceMargin: number
  viaPadClearance: number
  wireGapFloor: number
  bounds: Bounds2D
  clampWirePadding: number
  foreignByConnection: ReadonlyMap<string, ReadonlyArray<IndexedObstacle>>
}

export type PolyLineClearanceContext = ObstacleProjectionContext & {
  foreign: ReadonlyArray<IndexedObstacle>
  minWireClearance: number
  minViaClearance?: number
}

type ViaClearanceContext = ObstacleProjectionContext & {
  foreign: ReadonlyArray<IndexedObstacle>
  spilledOnly: boolean
  minViaClearance?: number
}

type PushAccumulator = {
  sumX: number
  sumY: number
  violatedCount: number
  maxDeficit: number
}

const EPSILON = 1e-6
const MAX_VIA_PROJECTION_PASSES = 8

export const toBoardPoint = (
  point: { x: number; y: number },
  frame: CoordinateFrame,
): { x: number; y: number } => ({
  x: frame.center.x + (point.x - frame.center.x) / frame.coordinateScale,
  y: frame.center.y + (point.y - frame.center.y) / frame.coordinateScale,
})

const isPadOrHoleElement = (
  element: AnyCircuitElement,
): element is CompiledCircuitObstacle => {
  if (element.type === "pcb_smtpad") return true
  if (element.type === "pcb_plated_hole") return true
  return element.type === "pcb_hole"
}

const compileSingleBoardObstacle = (
  obstacle: Obstacle,
  boardSpec: {
    layerCount: number
    boardTraceThickness: number
    viaDiameter: number
    orderStart: number
  },
): IndexedObstacle[] => {
  if (!isRepresentablePadOrHoleObstacle(obstacle)) return []
  const materialized = withMaterializedPadMetadata(obstacle, {
    fallbackIndex: boardSpec.orderStart,
    treatViaAsPad: true,
  })
  const elements = convertToCircuitJson(
    {
      layerCount: boardSpec.layerCount,
      minTraceWidth: boardSpec.boardTraceThickness,
      minViaDiameter: boardSpec.viaDiameter,
      bounds: {
        minX: materialized.center.x - materialized.width,
        maxX: materialized.center.x + materialized.width,
        minY: materialized.center.y - materialized.height,
        maxY: materialized.center.y + materialized.height,
      },
      obstacles: [materialized],
      connections: [],
    },
    [],
  )
  const compiled: IndexedObstacle[] = []
  let order = boardSpec.orderStart
  for (const element of elements) {
    if (!isPadOrHoleElement(element)) continue
    compiled.push(compileTraceClearanceObstacle(element, order))
    order += 1
  }
  return compiled
}

/** Compiles foreign board copper per connection while omitting same-net pads. */
export const buildForeignObstaclesByConnection = (
  node: NodeWithPortPoints,
  params: {
    obstacles: Obstacle[]
    connMap?: ConnectivityMap
    layerCount: number
    boardTraceThickness: number
    viaDiameter: number
    clearanceReach: number
  },
): Map<string, IndexedObstacle[]> => {
  const reach =
    Math.max(node.width, node.height) / 2 +
    params.viaDiameter +
    params.clearanceReach +
    0.35
  const nearby = filterNearbyIntraNodeObstacles(params.obstacles, {
    minX: node.center.x - reach,
    maxX: node.center.x + reach,
    minY: node.center.y - reach,
    maxY: node.center.y + reach,
  })
  if (nearby.length === 0) return new Map()
  const uniquePortRoutes = [
    ...new Map(
      node.portPoints.map((port) => [
        port.connectionName,
        {
          connectionName: port.connectionName,
          rootConnectionName: port.rootConnectionName,
        },
      ]),
    ).values(),
  ]
  const { connectedRouteNamesByObstacle } = getObstacleRouteConnectivity({
    obstacles: nearby,
    routes: uniquePortRoutes,
    connMap: params.connMap,
  })
  let nextOrder = 0
  const compiledByObstacle = nearby.map((obstacle) => {
    const items = compileSingleBoardObstacle(obstacle, {
      layerCount: params.layerCount,
      boardTraceThickness: params.boardTraceThickness,
      viaDiameter: params.viaDiameter,
      orderStart: nextOrder,
    })
    nextOrder += items.length
    return items
  })
  const foreignMap = new Map<string, IndexedObstacle[]>()
  for (const route of uniquePortRoutes) {
    const foreign = compiledByObstacle.flatMap((items, index) =>
      connectedRouteNamesByObstacle[index]!.includes(route.connectionName)
        ? []
        : items,
    )
    if (foreign.length > 0) foreignMap.set(route.connectionName, foreign)
  }
  return foreignMap
}

const getViaDrillLayers = (
  point: Pick<MHPoint2, "z1" | "z2">,
  context: Pick<
    ObstacleProjectionContext,
    "layerCount" | "allowBlindAndBuriedVias"
  >,
): LayerName[] => {
  const span = context.allowBlindAndBuriedVias
    ? {
        from_layer: mapZToLayerName(point.z1, context.layerCount),
        to_layer: mapZToLayerName(point.z2, context.layerCount),
      }
    : {
        from_layer: "top",
        to_layer: mapZToLayerName(context.layerCount - 1, context.layerCount),
      }
  return getViaLayers(span, context.layerCount) as LayerName[]
}

const resolveOutwardUnitVector = (
  boardPoint: { x: number; y: number },
  fallbackTarget: {
    clearanceCenter: { x: number; y: number }
    nodeCenter: { x: number; y: number }
  },
): { ux: number; uy: number } => {
  const awayX = boardPoint.x - fallbackTarget.clearanceCenter.x
  const awayY = boardPoint.y - fallbackTarget.clearanceCenter.y
  const awayLen = Math.hypot(awayX, awayY)
  if (awayLen > EPSILON) {
    return { ux: awayX / awayLen, uy: awayY / awayLen }
  }
  const toNodeX = fallbackTarget.nodeCenter.x - boardPoint.x
  const toNodeY = fallbackTarget.nodeCenter.y - boardPoint.y
  const toNodeLen = Math.hypot(toNodeX, toNodeY)
  if (toNodeLen > EPSILON) {
    return { ux: toNodeX / toNodeLen, uy: toNodeY / toNodeLen }
  }
  return { ux: 1, uy: 0 }
}

const accumulateViaObstaclePushes = (
  viaState: {
    boardPoint: { x: number; y: number }
    viaLayers: ReadonlyArray<LayerName>
  },
  context: Pick<
    ObstacleProjectionContext,
    "frame" | "viaDiameter" | "viaPadClearance"
  > & { foreign: ReadonlyArray<IndexedObstacle> },
): PushAccumulator => {
  let sumX = 0
  let sumY = 0
  let violatedCount = 0
  let maxDeficit = 0
  for (const obstacle of context.foreign) {
    if (!viaState.viaLayers.some((layer) => obstacle.layers.includes(layer))) {
      continue
    }
    const clearance = getTraceObstacleClearance(
      viaState.boardPoint,
      viaState.boardPoint,
      context.viaDiameter,
      obstacle,
    )
    if (clearance.gap >= context.viaPadClearance) continue
    const deficit = context.viaPadClearance - clearance.gap + 1e-3
    const unit = resolveOutwardUnitVector(viaState.boardPoint, {
      clearanceCenter: clearance.center,
      nodeCenter: context.frame.center,
    })
    violatedCount += 1
    if (deficit > maxDeficit) maxDeficit = deficit
    sumX += unit.ux * deficit
    sumY += unit.uy * deficit
  }
  return { sumX, sumY, violatedCount, maxDeficit }
}

const applySingleViaProjectionPass = (
  mPoint: MHPoint2,
  passState: {
    push: PushAccumulator
    prevPush: { x: number; y: number }
    frame: CoordinateFrame
  },
): { moved: boolean; nextPrevPush: { x: number; y: number } } => {
  const { push, prevPush, frame } = passState
  if (push.violatedCount === 0) {
    return { moved: false, nextPrevPush: prevPush }
  }
  const pushLen = Math.hypot(push.sumX, push.sumY)
  const opposedPrev = push.sumX * prevPush.x + push.sumY * prevPush.y < -1e-9
  const pinchedInChannel =
    opposedPrev || (push.violatedCount >= 2 && pushLen < push.maxDeficit * 0.8)
  if (pinchedInChannel) {
    // Opposing foreign pads pinch spilled vias inside narrow BGA streets; pull
    // back toward the cell center so the via escapes into the central pocket.
    const toCenterX = frame.center.x - mPoint.x
    const toCenterY = frame.center.y - mPoint.y
    const toCenterLen = Math.hypot(toCenterX, toCenterY)
    if (toCenterLen <= EPSILON) {
      return { moved: false, nextPrevPush: { x: 0, y: 0 } }
    }
    const step = Math.max(push.maxDeficit * 2, 0.12) * frame.coordinateScale
    mPoint.x += (toCenterX / toCenterLen) * step
    mPoint.y += (toCenterY / toCenterLen) * step
    return { moved: true, nextPrevPush: { x: 0, y: 0 } }
  }
  const scale = 1.05 * frame.coordinateScale
  mPoint.x += push.sumX * scale
  mPoint.y += push.sumY * scale
  return { moved: true, nextPrevPush: { x: push.sumX, y: push.sumY } }
}

const projectViaPointAwayFromForeignObstacles = (
  mPoint: MHPoint2,
  context: ObstacleProjectionContext & {
    foreign: ReadonlyArray<IndexedObstacle>
  },
): number => {
  const startX = mPoint.x
  const startY = mPoint.y
  const viaLayers = getViaDrillLayers(mPoint, context)
  let prevPush = { x: 0, y: 0 }
  for (let pass = 0; pass < MAX_VIA_PROJECTION_PASSES; pass += 1) {
    const boardPoint = toBoardPoint(mPoint, context.frame)
    const push = accumulateViaObstaclePushes({ boardPoint, viaLayers }, context)
    const step = applySingleViaProjectionPass(mPoint, {
      push,
      prevPush,
      frame: context.frame,
    })
    if (!step.moved) break
    prevPush = step.nextPrevPush
  }
  return Math.hypot(mPoint.x - startX, mPoint.y - startY)
}

const clampShiftedWirePoint = (
  mPoint: MHPoint2,
  shift: {
    dx: number
    dy: number
    bounds: Bounds2D
    clampPad: number
  },
): number => {
  const startX = mPoint.x
  const startY = mPoint.y
  mPoint.x = Math.max(
    shift.bounds.minX + shift.clampPad,
    Math.min(shift.bounds.maxX - shift.clampPad, mPoint.x + shift.dx),
  )
  mPoint.y = Math.max(
    shift.bounds.minY + shift.clampPad,
    Math.min(shift.bounds.maxY - shift.clampPad, mPoint.y + shift.dy),
  )
  return Math.hypot(mPoint.x - startX, mPoint.y - startY)
}

const pushSegmentEndpointsOffObstacle = (
  segment: {
    left: MHPoint2
    right: MHPoint2
    leftMovable: boolean
    rightMovable: boolean
  },
  spec: {
    obstacle: IndexedObstacle
    context: ObstacleProjectionContext
  },
): number => {
  const { context, obstacle } = spec
  const boardLeft = toBoardPoint(segment.left, context.frame)
  const boardRight = toBoardPoint(segment.right, context.frame)
  const clearance = getTraceObstacleClearance(
    boardLeft,
    boardRight,
    context.boardTraceThickness,
    obstacle,
  )
  if (clearance.gap >= context.wireGapFloor) return 0
  const boardMid = {
    x: (boardLeft.x + boardRight.x) / 2,
    y: (boardLeft.y + boardRight.y) / 2,
  }
  const unit = resolveOutwardUnitVector(boardMid, {
    clearanceCenter: clearance.center,
    nodeCenter: context.frame.center,
  })
  const deficit =
    (context.wireGapFloor - clearance.gap + 2e-3) *
    context.frame.coordinateScale
  const shift = {
    dx: unit.ux * deficit,
    dy: unit.uy * deficit,
    bounds: context.bounds,
    clampPad: context.clampWirePadding,
  }
  let moved = 0
  if (segment.leftMovable) moved += clampShiftedWirePoint(segment.left, shift)
  if (segment.rightMovable) moved += clampShiftedWirePoint(segment.right, shift)
  return moved
}

const projectPolyLineWireSegments = (
  polyLine: PolyLine2,
  context: ObstacleProjectionContext & {
    foreign: ReadonlyArray<IndexedObstacle>
  },
): number => {
  const points = [polyLine.start, ...polyLine.mPoints, polyLine.end]
  const lastIdx = points.length - 1
  let moved = 0
  for (let index = 0; index < lastIdx; index += 1) {
    const left = points[index]!
    const right = points[index + 1]!
    const leftMovable = index > 0 && left.z1 === left.z2
    const rightMovable = index + 1 < lastIdx && right.z1 === right.z2
    if (!leftMovable && !rightMovable) continue
    const layerName = mapZToLayerName(left.z2, context.layerCount)
    for (const obstacle of context.foreign) {
      if (!obstacle.layers.includes(layerName)) continue
      moved += pushSegmentEndpointsOffObstacle(
        { left, right, leftMovable, rightMovable },
        { obstacle, context },
      )
    }
  }
  return moved
}

/** Projects spilled vias and wire segments away from foreign board copper. */
export const projectPolyLinesAwayFromForeignCopper = (
  polyLines: PolyLine2[],
  context: ObstacleProjectionContext,
): number => {
  let totalMoved = 0
  for (const polyLine of polyLines) {
    const foreign = context.foreignByConnection.get(polyLine.connectionName)
    if (!foreign || foreign.length === 0) continue
    const lineContext = { ...context, foreign }
    for (const mPoint of polyLine.mPoints) {
      if (mPoint.z1 === mPoint.z2) continue
      totalMoved += projectViaPointAwayFromForeignObstacles(mPoint, lineContext)
    }
    totalMoved += projectPolyLineWireSegments(polyLine, lineContext)
  }
  return totalMoved
}

const isViaCenterOutsidePhysicalCell = (
  boardPoint: { x: number; y: number },
  physicalBounds: Bounds2D,
): boolean => {
  if (boardPoint.x < physicalBounds.minX - EPSILON) return true
  if (boardPoint.x > physicalBounds.maxX + EPSILON) return true
  if (boardPoint.y < physicalBounds.minY - EPSILON) return true
  return boardPoint.y > physicalBounds.maxY + EPSILON
}

const viaPointClearsForeignObstacles = (
  mPoint: MHPoint2,
  checkContext: Pick<
    PolyLineClearanceContext,
    | "frame"
    | "layerCount"
    | "allowBlindAndBuriedVias"
    | "viaDiameter"
    | "viaPadClearance"
    | "foreign"
    | "minViaClearance"
  >,
): boolean => {
  const requiredGap =
    checkContext.minViaClearance ?? checkContext.viaPadClearance
  const viaLayers = getViaDrillLayers(mPoint, checkContext)
  const boardPoint = toBoardPoint(mPoint, checkContext.frame)
  for (const obstacle of checkContext.foreign) {
    if (!viaLayers.some((layer) => obstacle.layers.includes(layer))) continue
    const gap = getTraceObstacleClearance(
      boardPoint,
      boardPoint,
      checkContext.viaDiameter,
      obstacle,
    ).gap
    if (gap < requiredGap - EPSILON) return false
  }
  return true
}

const shouldInspectPolyLineVia = (
  mPoint: MHPoint2,
  checkContext: Pick<
    ViaClearanceContext,
    "spilledOnly" | "frame" | "physicalBounds"
  >,
): boolean => {
  if (mPoint.z1 === mPoint.z2) return false
  if (!checkContext.spilledOnly) return true
  const boardPoint = toBoardPoint(mPoint, checkContext.frame)
  return isViaCenterOutsidePhysicalCell(boardPoint, checkContext.physicalBounds)
}

export const polyLineViasClearForeignCopper = (
  polyLine: PolyLine2,
  checkContext: ViaClearanceContext,
): boolean =>
  polyLine.mPoints.every(
    (mPoint) =>
      !shouldInspectPolyLineVia(mPoint, checkContext) ||
      viaPointClearsForeignObstacles(mPoint, checkContext),
  )

const segmentClearsForeignObstacles = (
  segment: { left: MHPoint2; right: MHPoint2 },
  checkContext: PolyLineClearanceContext,
): boolean => {
  const layer = mapZToLayerName(segment.left.z2, checkContext.layerCount)
  const boardLeft = toBoardPoint(segment.left, checkContext.frame)
  const boardRight = toBoardPoint(segment.right, checkContext.frame)
  for (const obstacle of checkContext.foreign) {
    if (!obstacle.layers.includes(layer)) continue
    const gap = getTraceObstacleClearance(
      boardLeft,
      boardRight,
      checkContext.boardTraceThickness,
      obstacle,
    ).gap
    if (gap < checkContext.minWireClearance - EPSILON) return false
  }
  return true
}

const polyLineSegmentsClearForeignCopper = (
  polyLine: PolyLine2,
  checkContext: PolyLineClearanceContext,
): boolean => {
  const points = [polyLine.start, ...polyLine.mPoints, polyLine.end]
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index]!
    const right = points[index + 1]!
    if (left.x === right.x && left.y === right.y) continue
    if (!segmentClearsForeignObstacles({ left, right }, checkContext)) {
      return false
    }
  }
  return true
}

export const polyLineClearsForeignCopper = (
  polyLine: PolyLine2,
  checkContext: PolyLineClearanceContext,
): boolean => {
  const viasOk = polyLineViasClearForeignCopper(polyLine, {
    ...checkContext,
    spilledOnly: false,
  })
  if (!viasOk) return false
  return polyLineSegmentsClearForeignCopper(polyLine, checkContext)
}

const singlePolyLineMatchesSpec = (
  polyLine: PolyLine2,
  spec: {
    context: ObstacleProjectionContext
    spilledOnly: boolean
    minViaClearance?: number
    minWireClearance?: number
  },
): boolean => {
  const { context, spilledOnly, minViaClearance, minWireClearance } = spec
  const foreign = context.foreignByConnection.get(polyLine.connectionName)
  if (!foreign || foreign.length === 0) return true
  if (minWireClearance === undefined) {
    return polyLineViasClearForeignCopper(polyLine, {
      ...context,
      foreign,
      spilledOnly,
      minViaClearance,
    })
  }
  return polyLineClearsForeignCopper(polyLine, {
    ...context,
    foreign,
    minWireClearance,
    minViaClearance,
  })
}

export const allPolyLinesClearForeignCopper = (
  polyLines: ReadonlyArray<PolyLine2>,
  spec: {
    context: ObstacleProjectionContext
    spilledOnly?: boolean
    minViaClearance?: number
    minWireClearance?: number
  },
): boolean => {
  if (spec.context.foreignByConnection.size === 0) return true
  const resolvedSpec = { ...spec, spilledOnly: spec.spilledOnly ?? false }
  return polyLines.every((polyLine) =>
    singlePolyLineMatchesSpec(polyLine, resolvedSpec),
  )
}
