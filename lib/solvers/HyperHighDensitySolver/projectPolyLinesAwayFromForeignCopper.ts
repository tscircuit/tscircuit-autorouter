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
  type Bounds2D,
  filterNearbyIntraNodeObstacles,
  isRepresentablePadOrHoleObstacle,
  withMaterializedPadMetadata,
} from "./evaluateIntraNodeBoardCopperDrc"
import { getObstacleRouteConnectivity } from "./getObstacleRouteConnectivity"

type CompiledCircuitObstacle = Extract<
  AnyCircuitElement,
  { type: "pcb_smtpad" | "pcb_plated_hole" | "pcb_hole" }
>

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
): element is CompiledCircuitObstacle =>
  element.type === "pcb_smtpad" ||
  element.type === "pcb_plated_hole" ||
  element.type === "pcb_hole"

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

const projectViaPointAwayFromForeignObstacles = (
  mPoint: MHPoint2,
  context: ObstacleProjectionContext & {
    foreign: ReadonlyArray<IndexedObstacle>
  },
): number => {
  const startX = mPoint.x
  const startY = mPoint.y
  const viaLayers = getViaDrillLayers(mPoint, context)
  let prevPushX = 0
  let prevPushY = 0

  for (let pass = 0; pass < MAX_VIA_PROJECTION_PASSES; pass += 1) {
    const boardPoint = toBoardPoint(mPoint, context.frame)
    let sumX = 0
    let sumY = 0
    let violatedCount = 0
    let maxDeficit = 0

    for (const obstacle of context.foreign) {
      if (!viaLayers.some((layer) => obstacle.layers.includes(layer))) {
        continue
      }
      const clearance = getTraceObstacleClearance(
        boardPoint,
        boardPoint,
        context.viaDiameter,
        obstacle,
      )
      if (clearance.gap >= context.viaPadClearance) continue
      const deficit = context.viaPadClearance - clearance.gap + 1e-3
      const unit = resolveOutwardUnitVector(boardPoint, {
        clearanceCenter: clearance.center,
        nodeCenter: context.frame.center,
      })
      violatedCount += 1
      if (deficit > maxDeficit) maxDeficit = deficit
      sumX += unit.ux * deficit
      sumY += unit.uy * deficit
    }

    if (violatedCount === 0) break

    const pushLen = Math.hypot(sumX, sumY)
    const opposedPrev = sumX * prevPushX + sumY * prevPushY < -1e-9
    const pinchedInChannel =
      opposedPrev || (violatedCount >= 2 && pushLen < maxDeficit * 0.8)

    if (pinchedInChannel) {
      // Opposing foreign pads pinch spilled vias inside narrow BGA streets;
      // pull toward the cell center so the via escapes into the central pocket.
      const toCenterX = context.frame.center.x - mPoint.x
      const toCenterY = context.frame.center.y - mPoint.y
      const toCenterLen = Math.hypot(toCenterX, toCenterY)
      if (toCenterLen <= EPSILON) break
      const step =
        Math.max(maxDeficit * 2, 0.12) * context.frame.coordinateScale
      mPoint.x += (toCenterX / toCenterLen) * step
      mPoint.y += (toCenterY / toCenterLen) * step
      prevPushX = 0
      prevPushY = 0
    } else {
      const scale = 1.05 * context.frame.coordinateScale
      mPoint.x += sumX * scale
      mPoint.y += sumY * scale
      prevPushX = sumX
      prevPushY = sumY
    }
  }

  return Math.hypot(mPoint.x - startX, mPoint.y - startY)
}

const clampShiftedWirePoint = (
  mPoint: MHPoint2,
  dx: number,
  dy: number,
  bounds: Bounds2D,
  clampPad: number,
): number => {
  const startX = mPoint.x
  const startY = mPoint.y
  mPoint.x = Math.max(
    bounds.minX + clampPad,
    Math.min(bounds.maxX - clampPad, mPoint.x + dx),
  )
  mPoint.y = Math.max(
    bounds.minY + clampPad,
    Math.min(bounds.maxY - clampPad, mPoint.y + dy),
  )
  return Math.hypot(mPoint.x - startX, mPoint.y - startY)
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
      const boardLeft = toBoardPoint(left, context.frame)
      const boardRight = toBoardPoint(right, context.frame)
      const clearance = getTraceObstacleClearance(
        boardLeft,
        boardRight,
        context.boardTraceThickness,
        obstacle,
      )
      if (clearance.gap >= context.wireGapFloor) continue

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
      const dx = unit.ux * deficit
      const dy = unit.uy * deficit
      if (leftMovable) {
        moved += clampShiftedWirePoint(
          left,
          dx,
          dy,
          context.bounds,
          context.clampWirePadding,
        )
      }
      if (rightMovable) {
        moved += clampShiftedWirePoint(
          right,
          dx,
          dy,
          context.bounds,
          context.clampWirePadding,
        )
      }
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
): boolean =>
  boardPoint.x < physicalBounds.minX - EPSILON ||
  boardPoint.x > physicalBounds.maxX + EPSILON ||
  boardPoint.y < physicalBounds.minY - EPSILON ||
  boardPoint.y > physicalBounds.maxY + EPSILON

/** Checks whether polyline vias and (optionally) wire segments clear foreign board copper. */
export const allPolyLinesClearForeignCopper = (
  polyLines: ReadonlyArray<PolyLine2>,
  spec: {
    context: ObstacleProjectionContext
    spilledOnly?: boolean
    minViaClearance?: number
    minWireClearance?: number
  },
): boolean => {
  const { context, minViaClearance, minWireClearance } = spec
  if (context.foreignByConnection.size === 0) return true
  const spilledOnly = spec.spilledOnly ?? false
  const requiredViaGap = minViaClearance ?? context.viaPadClearance

  for (const polyLine of polyLines) {
    const foreign = context.foreignByConnection.get(polyLine.connectionName)
    if (!foreign || foreign.length === 0) continue

    for (const mPoint of polyLine.mPoints) {
      if (mPoint.z1 === mPoint.z2) continue
      const boardPoint = toBoardPoint(mPoint, context.frame)
      if (
        spilledOnly &&
        !isViaCenterOutsidePhysicalCell(boardPoint, context.physicalBounds)
      ) {
        continue
      }
      const viaLayers = getViaDrillLayers(mPoint, context)
      for (const obstacle of foreign) {
        if (!viaLayers.some((layer) => obstacle.layers.includes(layer))) {
          continue
        }
        const gap = getTraceObstacleClearance(
          boardPoint,
          boardPoint,
          context.viaDiameter,
          obstacle,
        ).gap
        if (gap < requiredViaGap - EPSILON) return false
      }
    }

    if (minWireClearance !== undefined) {
      const points = [polyLine.start, ...polyLine.mPoints, polyLine.end]
      for (let index = 0; index < points.length - 1; index += 1) {
        const left = points[index]!
        const right = points[index + 1]!
        if (left.x === right.x && left.y === right.y) continue
        const layer = mapZToLayerName(left.z2, context.layerCount)
        const boardLeft = toBoardPoint(left, context.frame)
        const boardRight = toBoardPoint(right, context.frame)
        for (const obstacle of foreign) {
          if (!obstacle.layers.includes(layer)) continue
          const gap = getTraceObstacleClearance(
            boardLeft,
            boardRight,
            context.boardTraceThickness,
            obstacle,
          ).gap
          if (gap < minWireClearance - EPSILON) return false
        }
      }
    }
  }

  return true
}
