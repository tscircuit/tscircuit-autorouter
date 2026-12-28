import {
  pointToBoxDistance,
  pointToSegmentDistance,
} from "@tscircuit/math-utils"
import type { ConnectivityMap } from "circuit-json-to-connectivity-map"
import type { GraphicsObject } from "graphics-debug"
import { BaseSolver } from "lib/solvers/BaseSolver"
import type { Obstacle, SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { isSingleLayerConnectionPoint } from "lib/utils/connection-point-utils"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"
import { canPadHoldVia } from "./canPadHoldVia"
import { getViaInPadConnectivityMap } from "./getViaInPadConnectivityMap"

/** Positions and sizes closer than this, in mm, are the same. */
const VIA_IN_PAD_EPSILON = 1e-6

/** A pad terminal that may be entered from any copper layer through a via
 * drilled into the pad. Board-world millimetres, +X right, +Y up. */
export interface ViaInPadTerminal {
  x: number
  y: number
  padLayer: string
  viaDiameter: number
  viaHoleDiameter: number
}

type BoardPoint = { x: number; y: number }
type ViaRoutePoint = Extract<
  SimplifiedPcbTrace["route"][number],
  { route_type: "via" }
>

/** The board's via size and clearances that every offered land obeys, mm. */
type ViaInPadRules = {
  viaDiameter: number
  viaHoleDiameter: number
  viaToPadClearance: number
  minViaCenterSpacing: number
  copperLayers: string[]
}

/** The board's via rules; a board that allows via-in-pad must state them. */
function getViaInPadRules(srj: SimpleRouteJson): ViaInPadRules {
  const { padDiameter, holeDiameter } = getViaDimensions(srj)
  const viaToPadClearance =
    getViaToPadClearance(srj) ?? srj.minTraceToPadEdgeClearance
  if (viaToPadClearance === undefined) {
    throw new Error(
      "A board that allows via-in-pad needs minViaEdgeToPadEdgeClearance, minPadEdgeToPadEdgeClearance or minTraceToPadEdgeClearance",
    )
  }
  return {
    viaDiameter: padDiameter,
    viaHoleDiameter: holeDiameter,
    viaToPadClearance,
    minViaCenterSpacing:
      holeDiameter +
      (srj.minViaHoleEdgeToViaHoleEdgeClearance ?? viaToPadClearance),
    copperLayers: Array.from({ length: srj.layerCount }, (_, z) =>
      mapZToLayerName(z, srj.layerCount),
    ),
  }
}

/** True when routed copper comes closer to `point` than a via land there may. */
function isTraceWithinViaReach({
  trace,
  point,
  viaReach,
  viaDiameter,
}: {
  trace: SimplifiedPcbTrace
  point: BoardPoint
  /** Via land radius plus the via-to-pad clearance. */
  viaReach: number
  /** Land diameter of a routed via that does not report its own. */
  viaDiameter: number
}): boolean {
  return trace.route.some((routePoint, index) => {
    if (routePoint.route_type === "via") {
      return (
        Math.hypot(routePoint.x - point.x, routePoint.y - point.y) <
        viaReach +
          (routePoint.via_diameter ?? viaDiameter) / 2 -
          VIA_IN_PAD_EPSILON
      )
    }
    const previous = trace.route[index - 1]
    return (
      routePoint.route_type === "wire" &&
      previous?.route_type === "wire" &&
      previous.layer === routePoint.layer &&
      pointToSegmentDistance(point, previous, routePoint) <
        viaReach +
          Math.max(previous.width, routePoint.width) / 2 -
          VIA_IN_PAD_EPSILON
    )
  })
}

/** True when copper spanning layers (a plated hole, a via land) already sits
 * exactly at `point`. */
function hasSpanningObstacleAt({
  obstacles,
  point,
}: {
  obstacles: Obstacle[]
  point: BoardPoint
}): boolean {
  return obstacles.some(
    (obstacle) =>
      obstacle.layers.length > 1 &&
      Math.hypot(obstacle.center.x - point.x, obstacle.center.y - point.y) <
        VIA_IN_PAD_EPSILON,
  )
}

/** True when `via` is too close to `point` for a second drill there. */
function isDrillCrowdedByVia({
  via,
  point,
  rules,
}: {
  via: ViaRoutePoint
  point: BoardPoint
  rules: ViaInPadRules
}): boolean {
  const viaHoleDiameter = via.via_hole_diameter ?? rules.viaHoleDiameter
  const minCenterSpacing =
    rules.minViaCenterSpacing + (viaHoleDiameter - rules.viaHoleDiameter) / 2
  return (
    Math.hypot(via.x - point.x, via.y - point.y) <
    minCenterSpacing - VIA_IN_PAD_EPSILON
  )
}

/** True when a plated hole is too close to `point` for a second drill there.
 * An obstacle does not state the size of its hole, so its copper bounds it. */
function isDrillCrowdedByObstacle({
  obstacle,
  point,
  rules,
}: {
  obstacle: Obstacle
  point: BoardPoint
  rules: ViaInPadRules
}): boolean {
  return (
    obstacle.layers.length > 1 &&
    pointToBoxDistance(point, obstacle) <
      rules.minViaCenterSpacing - rules.viaHoleDiameter / 2 - VIA_IN_PAD_EPSILON
  )
}

/** Round same-net copper on every layer where a via is drilled into a pad. */
function getViaLandObstacle({
  center,
  viaDiameter,
  pad,
  copperLayers,
}: {
  center: BoardPoint
  viaDiameter: number
  pad: Obstacle
  copperLayers: string[]
}): Obstacle {
  return {
    type: "rect",
    shape: "circle",
    layers: [...copperLayers],
    // Exactly the terminal's coordinates: a spanning obstacle is matched to
    // its terminal by identical centre (getTerminalLayerIndicesByPcbPortId).
    center: { x: center.x, y: center.y },
    width: viaDiameter,
    height: viaDiameter,
    connectedTo: [...pad.connectedTo],
  }
}

/**
 * With `landViaInPadTerminals` on a board that allows via-in-pad, a pad that
 * can hold a via becomes a terminal on every copper layer: the land is
 * same-net copper centred on the pad, which the pipeline treats exactly like
 * a plated hole. A pad is offered
 * only when a through via at its centre clears all other-net copper on every
 * layer, so accepting the offer can never create a short, and only when it
 * keeps the hole-to-hole distance from every existing hole. A via that an
 * earlier routing phase drilled into a pad stays a land where it is, with its
 * own size, so it is not moved. addViaInPadVias drills the offered pads that a
 * route changes layers in.
 */
export class ViaInPadTerminalSolver extends BaseSolver {
  readonly srj: SimpleRouteJson
  readonly landViaInPadTerminals: boolean
  viaInPadTerminals: ViaInPadTerminal[] = []
  viaLands: Obstacle[] = []

  constructor({
    srj,
    landViaInPadTerminals,
  }: {
    srj: SimpleRouteJson
    landViaInPadTerminals: boolean
  }) {
    super()
    this.srj = srj
    this.landViaInPadTerminals = landViaInPadTerminals
  }

  override getSolverName(): string {
    return "ViaInPadTerminalSolver"
  }

  override _step(): void {
    if (this.landViaInPadTerminals && this.srj.allowViaInPad) {
      const rules = getViaInPadRules(this.srj)
      const connMap = getViaInPadConnectivityMap(this.srj)
      this.offerTerminalPads({ rules, connMap })
      this.keepDrilledPads({ rules, connMap })
    }
    this.stats = {
      offeredPadCount: this.viaInPadTerminals.length,
    }
    this.solved = true
  }

  /** Offers every connection terminal whose pad can hold a via. */
  private offerTerminalPads({
    rules,
    connMap,
  }: {
    rules: ViaInPadRules
    connMap: ConnectivityMap
  }): void {
    const { srj } = this
    const viaReach = rules.viaDiameter / 2 + rules.viaToPadClearance
    const considered = new Set<string>()
    for (const connection of srj.connections) {
      for (const point of connection.pointsToConnect) {
        const pcbPortId = point.pcb_port_id
        if (!isSingleLayerConnectionPoint(point)) continue
        if (!pcbPortId || considered.has(pcbPortId)) continue
        considered.add(pcbPortId)
        const pad = srj.obstacles.find(
          (obstacle) =>
            Boolean(obstacle.componentId) &&
            !obstacle.ccwRotationDegrees &&
            obstacle.layers.length === 1 &&
            obstacle.layers[0] === point.layer &&
            obstacle.connectedTo.includes(pcbPortId) &&
            Math.hypot(
              obstacle.center.x - point.x,
              obstacle.center.y - point.y,
            ) < VIA_IN_PAD_EPSILON,
        )
        if (!pad) continue
        const canHoldVia = canPadHoldVia({
          pad,
          obstacles: srj.obstacles,
          connMap,
          viaDiameter: rules.viaDiameter,
          viaToPadClearance: rules.viaToPadClearance,
        })
        if (!canHoldVia) continue
        // Routes change layers in the hole that is already there.
        const isDrillCrowded =
          srj.obstacles.some((obstacle) =>
            isDrillCrowdedByObstacle({ obstacle, point, rules }),
          ) ||
          (srj.traces ?? []).some((trace) =>
            trace.route.some(
              (routePoint) =>
                routePoint.route_type === "via" &&
                isDrillCrowdedByVia({ via: routePoint, point, rules }),
            ),
          )
        if (isDrillCrowded) continue
        const padNetId = connMap.getNetConnectedToId(pad.connectedTo[0]!)
        const blockedByTrace = (srj.traces ?? []).some(
          (trace) =>
            connMap.getNetConnectedToId(trace.pcb_trace_id) !== padNetId &&
            isTraceWithinViaReach({
              trace,
              point,
              viaReach,
              viaDiameter: rules.viaDiameter,
            }),
        )
        if (blockedByTrace) continue
        // Two pads of one net can overlap from opposite sides of the board (a
        // decoupling capacitor under its ball). Their two vias would be
        // drilled closer than holes may be, and one via already joins both.
        const crowdsOfferedVia = this.viaInPadTerminals.some(
          (terminal) =>
            Math.hypot(terminal.x - point.x, terminal.y - point.y) <
            rules.minViaCenterSpacing - VIA_IN_PAD_EPSILON,
        )
        if (crowdsOfferedVia) continue
        this.viaInPadTerminals.push({
          x: point.x,
          y: point.y,
          padLayer: point.layer,
          viaDiameter: rules.viaDiameter,
          viaHoleDiameter: rules.viaHoleDiameter,
        })
        this.viaLands.push(
          getViaLandObstacle({
            center: point,
            viaDiameter: rules.viaDiameter,
            pad,
            copperLayers: rules.copperLayers,
          }),
        )
      }
    }
  }

  /**
   * A via that an earlier phase drilled into a pad, so close to its centre
   * that no second one fits, stays a land on every layer for good. Without it
   * this phase sees a bare via inside a pad of a net it does not route, and
   * moves it.
   */
  private keepDrilledPads({
    rules,
    connMap,
  }: {
    rules: ViaInPadRules
    connMap: ConnectivityMap
  }): void {
    const { srj } = this
    for (const trace of srj.traces ?? []) {
      const traceNetId = connMap.getNetConnectedToId(trace.pcb_trace_id)
      for (const routePoint of trace.route) {
        if (routePoint.route_type !== "via") continue
        const isAlreadyLand = this.viaInPadTerminals.some(
          (terminal) =>
            Math.hypot(terminal.x - routePoint.x, terminal.y - routePoint.y) <
            VIA_IN_PAD_EPSILON,
        )
        if (isAlreadyLand) continue
        // A land that the routing problem already holds stays as it is.
        if (
          hasSpanningObstacleAt({ obstacles: srj.obstacles, point: routePoint })
        )
          continue
        const pad = srj.obstacles.find(
          (obstacle) =>
            Boolean(obstacle.componentId) &&
            obstacle.layers.length === 1 &&
            isDrillCrowdedByVia({
              via: routePoint,
              point: obstacle.center,
              rules,
            }) &&
            obstacle.connectedTo.length > 0 &&
            connMap.getNetConnectedToId(obstacle.connectedTo[0]!) ===
              traceNetId,
        )
        if (!pad) continue
        const drilledViaDiameter = routePoint.via_diameter ?? rules.viaDiameter
        this.viaInPadTerminals.push({
          x: routePoint.x,
          y: routePoint.y,
          padLayer: pad.layers[0]!,
          viaDiameter: drilledViaDiameter,
          viaHoleDiameter:
            routePoint.via_hole_diameter ?? rules.viaHoleDiameter,
        })
        this.viaLands.push(
          getViaLandObstacle({
            center: routePoint,
            viaDiameter: drilledViaDiameter,
            pad,
            copperLayers: rules.copperLayers,
          }),
        )
      }
    }
  }

  /** The routing problem with every offered via land added. */
  getOutputSimpleRouteJson(): SimpleRouteJson {
    if (!this.solved) {
      throw new Error("ViaInPadTerminalSolver has not solved yet")
    }
    if (this.viaLands.length === 0) return this.srj
    return {
      ...this.srj,
      obstacles: [...this.srj.obstacles, ...this.viaLands],
    }
  }

  override visualize(): GraphicsObject {
    return {
      circles: this.viaLands.map((land) => ({
        center: land.center,
        radius: land.width / 2,
        fill: "rgba(0, 160, 255, 0.35)",
        stroke: "rgba(0, 90, 200, 0.9)",
        label: `via-in-pad land, pad on ${
          this.viaInPadTerminals.find(
            (terminal) =>
              terminal.x === land.center.x && terminal.y === land.center.y,
          )?.padLayer
        }`,
      })),
    }
  }
}
