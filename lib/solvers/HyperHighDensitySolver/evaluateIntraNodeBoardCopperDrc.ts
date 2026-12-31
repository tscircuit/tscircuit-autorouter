import {
  createFixedObstacleViolationEvaluator,
  getFixedObstacleViolations,
} from "@tscircuit/repair04"
import type { AnyCircuitElement } from "circuit-json"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { Obstacle, SimpleRouteJson } from "lib/types"
import type { HighDensityBoardGeometry } from "lib/types/high-density-board-geometry"
import type {
  HighDensityIntraNodeRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"
import { annotateTraceEndpointPorts } from "lib/utils/autorouting-drc/annotateTraceEndpointPorts"
import { checkBoardTraceClearance } from "lib/utils/autorouting-drc/checkBoardTraceClearance"
import { checkViaPairClearance } from "lib/utils/autorouting-drc/checkViaPairClearance"
import { createTraceObstacleClearanceEvaluator } from "lib/utils/autorouting-drc/createTraceObstacleClearanceEvaluator"
import { createViaPadClearanceEvaluator } from "lib/utils/autorouting-drc/createViaPadClearanceEvaluator"
import { convertHdRouteToSimplifiedRoute } from "lib/utils/convertHdRouteToSimplifiedRoute"
import {
  convertToCircuitJson,
  createPcbBoardElement,
} from "lib/utils/convertToCircuitJson"
import { createDrcConnectivityMap } from "lib/utils/createDrcConnectivityMap"
import { type LayerName, mapZToLayerName } from "lib/utils/mapZToLayerName"
import { getObstacleRouteConnectivity } from "./getObstacleRouteConnectivity"

export type Bounds2D = {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export type IntraNodeBoardCopperDrcInput = {
  node: NodeWithPortPoints
  routes: HighDensityIntraNodeRoute[]
  obstacles: Obstacle[]
  connMap?: ConnectivityMap
  layerCount: number
  traceThickness: number
  viaDiameter: number
  traceClearance: number
  viaPadClearance?: number
  useCustomFixedClearances?: boolean
  materializeUnannotatedPads?: boolean
  checkSiblingViaClearance?: boolean
  boardGeometry?: HighDensityBoardGeometry
}

export type IntraNodeBoardCopperDrcResult = {
  boardObstaclesChecked: number
  boardDrcIssueCount: number
  firstErrorMessage?: string
}

const unscalePoint = <T extends { x: number; y: number }>(
  point: T,
  frame: { center: { x: number; y: number }; coordinateScale: number },
): T => ({
  ...point,
  x: frame.center.x + (point.x - frame.center.x) / frame.coordinateScale,
  y: frame.center.y + (point.y - frame.center.y) / frame.coordinateScale,
})

/** Maps scaled Grow/Shrink search coordinates back into physical board mm. */
export const unscaleIntraNodeRoutesToBoard = (
  routes: ReadonlyArray<HighDensityIntraNodeRoute>,
  frame: { center: { x: number; y: number }; coordinateScale: number },
): HighDensityIntraNodeRoute[] => {
  if (frame.coordinateScale === 1) return [...routes]
  return routes.map((route) => ({
    ...route,
    route: route.route.map((point) => unscalePoint(point, frame)),
    vias: route.vias.map((via) => unscalePoint(via, frame)),
  }))
}

const computeRouteSearchEnvelope = (
  input: Pick<
    IntraNodeBoardCopperDrcInput,
    | "routes"
    | "traceThickness"
    | "viaDiameter"
    | "traceClearance"
    | "viaPadClearance"
  >,
): Bounds2D => {
  const points = input.routes.flatMap((route) => route.route)
  const margin = Math.max(
    input.traceClearance,
    input.viaPadClearance ?? 0.1,
    0.1,
  )
  const clearance =
    Math.max(input.traceThickness, input.viaDiameter) / 2 + margin + 1e-6
  return {
    minX: Math.min(...points.map((point) => point.x)) - clearance,
    maxX: Math.max(...points.map((point) => point.x)) + clearance,
    minY: Math.min(...points.map((point) => point.y)) - clearance,
    maxY: Math.max(...points.map((point) => point.y)) + clearance,
  }
}

/**
 * Filters board obstacles to the circumscribed disk envelope around candidate
 * segments so rotated and axis-aligned copper outside range is skipped cheaply.
 */
export const filterNearbyIntraNodeObstacles = (
  obstacles: ReadonlyArray<Obstacle>,
  envelope: Bounds2D,
): Obstacle[] =>
  obstacles.filter((obstacle) => {
    if (obstacle.isFanoutSourceKeepout || obstacle.representsFutureVia) {
      return false
    }
    const radius = Math.hypot(obstacle.width, obstacle.height) / 2
    return (
      obstacle.center.x + radius >= envelope.minX &&
      obstacle.center.x - radius <= envelope.maxX &&
      obstacle.center.y + radius >= envelope.minY &&
      obstacle.center.y - radius <= envelope.maxY
    )
  })

const hasRepresentedPadMetadata = (
  meta: NonNullable<Obstacle["circuitJsonMetadata"]>,
): boolean =>
  Boolean(
    meta.pcb_smtpad_id ||
      meta.pcb_plated_hole_id ||
      meta.pcb_via_id ||
      (meta.source_component_name && meta.source_port_name),
  )

/**
 * Distinguishes physical pads, vias, and board holes from synthetic keepout
 * envelopes and unannotated preloaded trace segments.
 */
export const isRepresentablePadOrHoleObstacle = (
  obstacle: Obstacle,
): boolean => {
  if (
    obstacle.isCopperPour ||
    obstacle.isFanoutSourceKeepout ||
    obstacle.representsFutureVia
  ) {
    return false
  }
  if (obstacle.isNonPlatedHole) return true
  const meta = obstacle.circuitJsonMetadata
  if (meta && hasRepresentedPadMetadata(meta)) return true
  return Boolean(obstacle.obstacleId || obstacle.componentId)
}

/**
 * Benchmark SRJ obstacles often carry an obstacleId without circuitJsonMetadata.
 * Synthesize pad and port identifiers locally so Circuit JSON DRC evaluators
 * retain foreign pads and link same-net pads outside full-board conversion.
 */
export const withMaterializedPadMetadata = (
  obstacle: Obstacle,
  spec: {
    fallbackIndex: number
    ownedPortId?: string
    treatViaAsPad?: boolean
  },
): Obstacle => {
  if (!isRepresentablePadOrHoleObstacle(obstacle) || obstacle.isNonPlatedHole) {
    return obstacle
  }
  const meta = { ...(obstacle.circuitJsonMetadata ?? {}) }
  if (spec.treatViaAsPad && meta.pcb_via_id) {
    meta.pcb_plated_hole_id ??= meta.pcb_via_id
    delete meta.pcb_via_id
  }
  if (!hasRepresentedPadMetadata(meta)) {
    const fallbackId = obstacle.obstacleId ?? `board_pad_${spec.fallbackIndex}`
    if (obstacle.layers.length > 1) {
      meta.pcb_plated_hole_id = fallbackId
    } else {
      meta.pcb_smtpad_id = fallbackId
    }
  }
  if (spec.ownedPortId && !meta.pcb_port_id) {
    meta.pcb_port_id = spec.ownedPortId
  }
  return { ...obstacle, circuitJsonMetadata: meta }
}

const buildSyntheticNodeSrj = (
  input: IntraNodeBoardCopperDrcInput,
  nearbyObstacles: Obstacle[],
): SimpleRouteJson => {
  const { node, routes, connMap, layerCount } = input
  const { connectedRouteNamesByObstacle, connectedObstaclesByRoute } =
    getObstacleRouteConnectivity({
      obstacles: nearbyObstacles,
      routes,
      connMap,
    })
  const rawObstacles = nearbyObstacles.map((obstacle, obstacleIndex) => ({
    ...obstacle,
    connectedTo: [
      ...obstacle.connectedTo,
      ...connectedRouteNamesByObstacle[obstacleIndex]!,
    ],
  }))
  const obstacles = input.materializeUnannotatedPads
    ? rawObstacles.map((obstacle, obstacleIndex) =>
        withMaterializedPadMetadata(obstacle, {
          fallbackIndex: obstacleIndex,
          ownedPortId:
            connectedRouteNamesByObstacle[obstacleIndex]!.length > 0
              ? `__owned_pad_port_${obstacleIndex}`
              : undefined,
        }),
      )
    : rawObstacles
  const obstacleByRaw = new Map(
    nearbyObstacles.map((raw, index) => [raw, obstacles[index]!]),
  )
  const fallbackLayer = mapZToLayerName(0, layerCount)

  return {
    layerCount,
    minTraceWidth: input.traceThickness,
    minViaDiameter: input.viaDiameter,
    bounds: {
      minX: node.center.x - node.width / 2,
      maxX: node.center.x + node.width / 2,
      minY: node.center.y - node.height / 2,
      maxY: node.center.y + node.height / 2,
    },
    ...input.boardGeometry,
    obstacles,
    connections: routes.map((route, routeIndex) => ({
      name: route.connectionName,
      rootConnectionName: route.rootConnectionName,
      __netConnectionName: route.rootConnectionName ?? route.connectionName,
      pointsToConnect: [
        ...[route.route[0]!, route.route.at(-1)!].map((point) => ({
          x: point.x,
          y: point.y,
          layer: mapZToLayerName(point.z, layerCount),
        })),
        // Register ownership independently of whether this partial route reaches its pad in the current node.
        ...connectedObstaclesByRoute[routeIndex]!.flatMap((raw) => {
          const obstacle = obstacleByRaw.get(raw) ?? raw
          const pcbPortId = obstacle.circuitJsonMetadata?.pcb_port_id
          if (!pcbPortId) return []
          const obstacleLayer = input.materializeUnannotatedPads
            ? ((obstacle.layers[0] as LayerName | undefined) ?? fallbackLayer)
            : fallbackLayer
          return [
            {
              ...obstacle.center,
              layer: obstacleLayer,
              pcb_port_id: pcbPortId,
            },
          ]
        }),
      ],
    })),
  }
}

/** Evaluates intra-node candidate routes against nearby physical board copper. */
export const evaluateIntraNodeBoardCopperDrc = (
  input: IntraNodeBoardCopperDrcInput,
): IntraNodeBoardCopperDrcResult => {
  if (input.routes.length === 0) {
    return { boardObstaclesChecked: 0, boardDrcIssueCount: 0 }
  }
  const envelope = computeRouteSearchEnvelope(input)
  const nearbyObstacles = filterNearbyIntraNodeObstacles(
    input.obstacles,
    envelope,
  )
  const srj = buildSyntheticNodeSrj(input, nearbyObstacles)
  const traces = input.routes.map((route, index) => ({
    type: "pcb_trace" as const,
    pcb_trace_id: `${route.connectionName}_${index}`,
    connection_name: route.connectionName,
    route: convertHdRouteToSimplifiedRoute(route, input.layerCount),
  }))
  const circuitJson = convertToCircuitJson(srj, traces)
  if (input.boardGeometry) {
    circuitJson.push(createPcbBoardElement(srj))
  }

  const drcConnectivity = createDrcConnectivityMap(circuitJson)
  annotateTraceEndpointPorts(circuitJson)
  const clearanceErrors = createTraceObstacleClearanceEvaluator(circuitJson, {
    traceClearance: input.traceClearance,
  })(circuitJson, drcConnectivity)
  const viaPadOptions =
    input.viaPadClearance === undefined
      ? {}
      : { minClearance: input.viaPadClearance }
  const viaPairErrors =
    input.checkSiblingViaClearance === false
      ? []
      : checkViaPairClearance(circuitJson, drcConnectivity, {
          viaClearance: input.traceClearance,
        })
  const errors = [
    ...clearanceErrors.traceErrors,
    ...checkBoardTraceClearance(circuitJson),
    ...clearanceErrors.viaErrors,
    ...clearanceErrors.padErrors,
    ...clearanceErrors.holeErrors,
    ...createViaPadClearanceEvaluator(circuitJson, viaPadOptions)(
      circuitJson,
      drcConnectivity,
    ),
    ...viaPairErrors,
  ]
  const fixedViolationCount = input.useCustomFixedClearances
    ? createFixedObstacleViolationEvaluator({
        srj: { ...srj, traces: undefined },
        routes: input.routes,
        traceClearance: input.traceClearance,
        viaClearance: input.viaPadClearance ?? 0.1,
      })(input.routes).length
    : getFixedObstacleViolations({
        srj: { ...srj, traces: undefined },
        routes: input.routes,
      }).length

  return {
    boardObstaclesChecked: nearbyObstacles.length,
    boardDrcIssueCount: errors.length + fixedViolationCount,
    firstErrorMessage: errors[0]?.message as string | undefined,
  }
}
