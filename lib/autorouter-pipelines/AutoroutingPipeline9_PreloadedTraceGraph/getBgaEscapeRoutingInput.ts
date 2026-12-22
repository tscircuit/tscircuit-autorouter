import {
  BgaEscapeRoutingSolver,
  cellsPerBallPitch,
  type BgaEscapeRoutingSolverInput,
  hasLocalThroughViaEscapes,
} from "@tscircuit/bga-escape-routing-solver"
import { BgaGrid } from "lib/solvers/BgaTopologyGeneratorSolver/bga-grid"
import type { DetectedComponent } from "lib/solvers/ComponentDetectionSolver/ComponentDetectionSolver"
import { getBgaLikeObstacleSubset } from "lib/solvers/ComponentDetectionSolver/detectors/bga/BgaComponentDetector"
import type { SimpleRouteConnection, SimpleRouteJson } from "lib/types"
import { getViaDimensions } from "lib/utils/getViaDimensions"
import { getInitiallyConnectedMapFromSimpleRouteJson } from "lib/utils/get-initially-connected-map-from-simple-route-json"
import { getViaToPadClearance } from "lib/utils/getViaToPadClearance"
import { getBgaSignalLayers } from "./getBgaSignalLayers"
import { supportsBgaEscapeRouting } from "./supportsBgaEscapeRouting"

export type BgaEscapeBoard = {
  inputSrj: SimpleRouteJson
  pointPairs?: SimpleRouteConnection[]
  components?: DetectedComponent[]
}

export function getBgaEscapeRoutingInput({
  inputSrj,
  pointPairs,
  components,
}: BgaEscapeBoard): BgaEscapeRoutingSolverInput | undefined {
  const clearance = inputSrj.minTraceToPadEdgeClearance
  if (clearance === undefined || !supportsBgaEscapeRouting(inputSrj)) return
  if (!pointPairs || !components) {
    throw new Error(
      "BGA routing requires point-paired connections and detected components",
    )
  }
  if (
    pointPairs.some(
      (pair) =>
        pair.pointsToConnect.length !== 2 ||
        pair.pointsToConnect.some((point) => !point.pcb_port_id),
    )
  )
    return

  const terminalIds = pointPairs.flatMap((pair) =>
    pair.pointsToConnect.map((point) => point.pcb_port_id),
  )
  const distinctTerminalIds = new Set(terminalIds)
  const hasSharedTerminal = distinctTerminalIds.size < terminalIds.length
  const initiallyConnected =
    getInitiallyConnectedMapFromSimpleRouteJson(inputSrj)
  // Pads already joined by fixed copper share the same routed component.
  const terminalComponents = new Set(
    terminalIds.map((id) => initiallyConnected.getNetConnectedToId(id!) ?? id),
  )
  const hasSharedComponent = terminalComponents.size < terminalIds.length
  // The MST omits branches that supplied copper already connects.
  const connections = inputSrj.connections
    .map((connection) => ({
      ...connection,
      pointsToConnect: connection.pointsToConnect.filter((point) =>
        distinctTerminalIds.has(point.pcb_port_id),
      ),
    }))
    .filter((connection) => connection.pointsToConnect.length >= 2)
  const expectedPairs = connections.reduce(
    (total, connection) =>
      total +
      new Set(
        connection.pointsToConnect.map(
          (point) =>
            initiallyConnected.getNetConnectedToId(point.pcb_port_id!) ??
            point.pcb_port_id,
        ),
      ).size -
      1,
    0,
  )
  if (pointPairs.length !== expectedPairs) return
  const signalLayers = getBgaSignalLayers(inputSrj)
  if (!signalLayers.some((z) => z > 0 && z < inputSrj.layerCount - 1)) return
  const bgaIds = new Set(
    components
      .filter((component) => component.componentKind === "bga")
      .map((component) => component.componentId),
  )
  const ballsByComponent = Map.groupBy(
    inputSrj.obstacles.filter(
      (pad) =>
        pad.shape === "circle" &&
        pad.componentId &&
        bgaIds.has(pad.componentId),
    ),
    (pad) => pad.componentId,
  )
  const packages = [...ballsByComponent.values()].sort(
    (a, b) => b.length - a.length,
  )
  for (const pads of packages) {
    // Off-grid fiducials belong to the footprint but do not define its ball lattice.
    const balls = getBgaLikeObstacleSubset(pads)
    if (!balls) continue
    const grid = BgaGrid.fromObstacles(balls)
    if (!grid) continue
    const pitch = Math.round(Math.min(grid.pitchX, grid.pitchY) * 1e6) / 1e6
    const freeWidth =
      pitch - Math.max(grid.padWidth, grid.padHeight) - 2 * clearance
    const narrowChannel = inputSrj.connections.some((connection) => {
      const width =
        connection.nominalTraceWidth ??
        connection.width ??
        inputSrj.minTraceWidth
      return freeWidth >= width && freeWidth - width < pitch / cellsPerBallPitch
    })
    if (narrowChannel || hasSharedComponent) {
      const routingInput: BgaEscapeRoutingSolverInput = {
        board: {
          bounds: inputSrj.bounds,
          layerCount: inputSrj.layerCount,
          minTraceWidth: inputSrj.minTraceWidth,
          minBoardEdgeClearance: inputSrj.minBoardEdgeClearance,
          minViaHoleEdgeToViaHoleEdgeClearance:
            inputSrj.minViaHoleEdgeToViaHoleEdgeClearance,
          minPadEdgeToPadEdgeClearance:
            inputSrj.minPadEdgeToPadEdgeClearance ?? 0.1,
          traceClearance: clearance,
          viaToPadClearance: getViaToPadClearance(inputSrj) ?? clearance,
          via: getViaDimensions(inputSrj),
          obstacles: inputSrj.obstacles,
          connections,
          fixedTraces: inputSrj.traces,
        },
        pointPairs,
        signalLayers,
        bga: { center: balls[0]!.center, pitch },
      }
      // Preserve reserved escapes when every pad has via access. A pad with
      // no drill access can instead start on its permitted signal surface.
      if (hasLocalThroughViaEscapes(routingInput)) return routingInput
      // Pad starts need independent branch endpoints, without a shared hub escape.
      if (hasSharedTerminal) return
      const padIds = connections.flatMap((connection) =>
        connection.pointsToConnect.map((point) => point.pcb_port_id),
      )
      if (new Set(padIds).size !== padIds.length) return
      routingInput.terminalRouting = "start_on_pad"
      // Pad starts intentionally skip via reservations on permitted signal layers.
      // Check the remaining escapes without requiring a via for every terminal.
      const padStartSolver = new BgaEscapeRoutingSolver(routingInput)
      if (!padStartSolver.prepareEscapes()) return
      return routingInput
    }
  }
}
