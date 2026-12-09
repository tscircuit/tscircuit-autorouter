import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { SimpleRouteJson } from "lib/types"
import type { HighDensityRoute } from "lib/types/high-density-types"
import { minimumDistanceBetweenSegments } from "lib/utils/minimumDistanceBetweenSegments"
import {
  arePipeline9RoutesOnSameNet,
  getPipeline9RouteCopperGeometry,
  type Pipeline9RouteCopperGeometry,
} from "./pipeline9FixedRouteCopper"

type CopperPrimitive = {
  start: { x: number; y: number }
  end: { x: number; y: number }
  radius: number
  minZ: number
  maxZ: number
}

export type PeerCopperShortfallContext = {
  fixedRoutes: ReadonlyArray<HighDensityRoute>
  padConnectivityMap: ConnectivityMap
  clearance: number
  board: Pick<SimpleRouteJson, "layerCount" | "allowBlindAndBuriedVias">
}

const toCopperPrimitives = (
  geometry: Pipeline9RouteCopperGeometry,
): CopperPrimitive[] => [
  ...geometry.wireSegments.map((wire) => ({
    start: wire.start,
    end: wire.end,
    radius: wire.width / 2,
    minZ: wire.z,
    maxZ: wire.z,
  })),
  ...geometry.viaSpans.map((via) => ({
    start: via.center,
    end: via.center,
    radius: via.diameter / 2,
    minZ: via.minZ,
    maxZ: via.maxZ,
  })),
]

const measurePrimitiveShortfall = (
  pair: { left: CopperPrimitive; right: CopperPrimitive },
  clearance: number,
): number => {
  if (pair.left.minZ > pair.right.maxZ || pair.right.minZ > pair.left.maxZ) {
    return 0
  }
  const required = pair.left.radius + pair.right.radius + clearance
  const dist = minimumDistanceBetweenSegments(
    pair.left.start,
    pair.left.end,
    pair.right.start,
    pair.right.end,
  )
  return Math.max(0, required - dist)
}

const measurePrimitiveAgainstList = (
  left: CopperPrimitive,
  rightContext: {
    primitives: ReadonlyArray<CopperPrimitive>
    clearance: number
  },
): number => {
  let maxShortfall = 0
  for (const right of rightContext.primitives) {
    const shortfall = measurePrimitiveShortfall(
      { left, right },
      rightContext.clearance,
    )
    if (shortfall > maxShortfall) maxShortfall = shortfall
  }
  return maxShortfall
}

const measureRoutePairShortfall = (
  pair: { left: HighDensityRoute; right: HighDensityRoute },
  context: PeerCopperShortfallContext,
): number => {
  if (arePipeline9RoutesOnSameNet(pair, context.padConnectivityMap)) {
    return 0
  }
  const leftPrimitives = toCopperPrimitives(
    getPipeline9RouteCopperGeometry(pair.left, context.board),
  )
  const rightPrimitives = toCopperPrimitives(
    getPipeline9RouteCopperGeometry(pair.right, context.board),
  )
  const rightContext = {
    primitives: rightPrimitives,
    clearance: context.clearance,
  }
  let maxShortfall = 0
  for (const left of leftPrimitives) {
    const shortfall = measurePrimitiveAgainstList(left, rightContext)
    if (shortfall > maxShortfall) maxShortfall = shortfall
  }
  return maxShortfall
}

const sumSiblingShortfallsAfter = (
  routes: ReadonlyArray<HighDensityRoute>,
  loopContext: { leftIndex: number; context: PeerCopperShortfallContext },
): number => {
  let total = 0
  const left = routes[loopContext.leftIndex]!
  for (
    let rightIndex = loopContext.leftIndex + 1;
    rightIndex < routes.length;
    rightIndex += 1
  ) {
    const right = routes[rightIndex]!
    total += measureRoutePairShortfall({ left, right }, loopContext.context)
  }
  return total
}

const sumFixedPeerShortfalls = (
  left: HighDensityRoute,
  context: PeerCopperShortfallContext,
): number => {
  let total = 0
  for (const fixedRoute of context.fixedRoutes) {
    const pair = { left, right: fixedRoute }
    total += measureRoutePairShortfall(pair, context)
  }
  return total
}

/** Sums different-net copper clearance shortfalls among sibling node routes. */
export const measureSiblingPeerShortfall = (
  routes: ReadonlyArray<HighDensityRoute>,
  context: PeerCopperShortfallContext,
): number => {
  let total = 0
  for (let leftIndex = 0; leftIndex < routes.length; leftIndex += 1) {
    total += sumSiblingShortfallsAfter(routes, { leftIndex, context })
  }
  return total
}

/** Sums different-net copper clearance shortfalls against immovable fixed routes. */
export const measureFixedPeerShortfall = (
  routes: ReadonlyArray<HighDensityRoute>,
  context: PeerCopperShortfallContext,
): number => {
  let total = 0
  for (const route of routes) {
    total += sumFixedPeerShortfalls(route, context)
  }
  return total
}

/** Sums continuous different-net copper clearance shortfalls in millimetres. */
export const measureForceImprovePeerShortfall = (
  routes: ReadonlyArray<HighDensityRoute>,
  context: PeerCopperShortfallContext,
): number =>
  measureSiblingPeerShortfall(routes, context) +
  measureFixedPeerShortfall(routes, context)

/** Expands violating local route indexes to include same-net sibling routes. */
export const expandSameNetLocalIndexes = (
  routes: ReadonlyArray<HighDensityRoute>,
  context: {
    seedLocalIndexes: ReadonlySet<number>
    padConnectivityMap: ConnectivityMap
  },
): Set<number> => {
  const expanded = new Set<number>(context.seedLocalIndexes)
  for (const seedIndex of context.seedLocalIndexes) {
    const seedRoute = routes[seedIndex]!
    for (const [candidateIndex, candidateRoute] of routes.entries()) {
      if (expanded.has(candidateIndex)) continue
      const sameNet = arePipeline9RoutesOnSameNet(
        { left: seedRoute, right: candidateRoute },
        context.padConnectivityMap,
      )
      if (sameNet) expanded.add(candidateIndex)
    }
  }
  return expanded
}
