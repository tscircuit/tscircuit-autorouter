import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { HighDensityIntraNodeRoute } from "lib/types/high-density-types"
import { getXyPointKey } from "lib/autorouter-pipelines/AutoroutingPipeline8/getXyPointKey"
import { getPoint3Key } from "./routeStitchingShared"

type RoutePoint = HighDensityIntraNodeRoute["route"][number]
type PointOccurrence = { routeIndex: number; isVia: boolean }
type XyPointKey = ReturnType<typeof getXyPointKey>
type Point3Key = ReturnType<typeof getPoint3Key>

function getPieceVias(
  points: RoutePoint[],
  vias: HighDensityIntraNodeRoute["vias"],
): HighDensityIntraNodeRoute["vias"] {
  const transitionKeys = new Set<XyPointKey>()
  for (let index = 1; index < points.length; index++) {
    const previous = points[index - 1]!
    const current = points[index]!
    if (previous.z !== current.z) transitionKeys.add(getXyPointKey(current))
  }
  return vias.filter((via) => transitionKeys.has(getXyPointKey(via)))
}

/** Expose existing shared via vertices to the endpoint stitch graph. Splitting
 * keeps the original copper and terminal identities; it adds no stitch or via. */
export function splitRoutesAtSharedViaJunctions({
  hdRoutes,
  connMap,
}: {
  hdRoutes: HighDensityIntraNodeRoute[]
  connMap: ConnectivityMap
}): HighDensityIntraNodeRoute[] {
  const occurrences = new Map<Point3Key, PointOccurrence[]>()
  const viaKeys = hdRoutes.map(
    (route) => new Set(route.vias.map(getXyPointKey)),
  )
  for (const [routeIndex, route] of hdRoutes.entries()) {
    for (const point of route.route) {
      const key = getPoint3Key(point)
      const entries = occurrences.get(key)
      const occurrence = {
        routeIndex,
        isVia: viaKeys[routeIndex]!.has(getXyPointKey(point)),
      }
      if (entries) entries.push(occurrence)
      else occurrences.set(key, [occurrence])
    }
  }

  return hdRoutes.flatMap((route, routeIndex): HighDensityIntraNodeRoute[] => {
    const cuts = [0]
    for (let index = 1; index < route.route.length - 1; index++) {
      const point = route.route[index]!
      const entries = occurrences.get(getPoint3Key(point))!
      const isVia = viaKeys[routeIndex]!.has(getXyPointKey(point))
      if (
        entries.some(
          (entry) =>
            entry.routeIndex !== routeIndex &&
            (isVia || entry.isVia) &&
            connMap.areIdsConnected(
              route.connectionName,
              hdRoutes[entry.routeIndex]!.connectionName,
            ),
        )
      )
        cuts.push(index)
    }
    if (cuts.length === 1) return [route]
    cuts.push(route.route.length - 1)
    const pieces: HighDensityIntraNodeRoute[] = []
    for (let index = 1; index < cuts.length; index++) {
      const start = cuts[index - 1]!
      const end = cuts[index]!
      const points = route.route.slice(start, end + 1)
      const pointKeys = new Set(points.map(getXyPointKey))
      pieces.push({
        ...route,
        route: points,
        vias: getPieceVias(points, route.vias),
        startPcbPortId: start === 0 ? route.startPcbPortId : undefined,
        endPcbPortId:
          end === route.route.length - 1 ? route.endPcbPortId : undefined,
        ...(route.jumpers && {
          jumpers: route.jumpers.filter(
            (jumper) =>
              pointKeys.has(getXyPointKey(jumper.start)) &&
              pointKeys.has(getXyPointKey(jumper.end)),
          ),
        }),
      })
    }
    if (
      route.jumpers?.some(
        (jumper) => !pieces.some((piece) => piece.jumpers?.includes(jumper)),
      )
    ) {
      throw new Error("A jumper cannot be partitioned at a shared via junction")
    }
    return pieces
  })
}
