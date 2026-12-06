import { describe, expect, test } from "bun:test"
import type { AnyCircuitElement } from "circuit-json"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { Pipeline9RegionalFallbackSolver } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/Pipeline9RegionalFallbackSolver"
import type { PreloadedHighDensityRoute } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/convertPreloadedTraceToHdRoutes"
import {
  addTerminalPcbPortIds,
  preparePreloadedTerminalRoutes,
} from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/pipeline9TerminalRoutes"
import type {
  HighDensityRoute,
  NodeWithPortPoints,
  PortPoint,
} from "lib/types/high-density-types"
import type { Obstacle } from "lib/types/srj-types"
import { checkTraceContinuity } from "lib/utils/autorouting-drc/checkTraceContinuity"
import {
  getDrcReadableElementName,
  getDrcReadablePortName,
  getDrcReadableTraceName,
} from "lib/utils/autorouting-drc/drcReadableNames"

function createCountingConnMap(netMap: Record<string, string[]>) {
  const base = new ConnectivityMap(netMap)
  let lookups = 0
  const proxy = new Proxy(base, {
    get(target, prop, receiver) {
      if (prop === "getNetConnectedToId") {
        return (id: string) => {
          lookups++
          return target.getNetConnectedToId(id)
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
  return {
    connMap: proxy,
    getLookups: () => lookups,
    resetLookups: () => {
      lookups = 0
    },
  }
}

describe("Pipeline9 preloaded terminal, DRC readable name, continuity, and fallback indexing (#3342)", () => {
  test("addTerminalPcbPortIds and preparePreloadedTerminalRoutes avoid O(R*T) and O(R*O) scans", () => {
    const count = 300
    const netMap: Record<string, string[]> = {}
    const routes: PreloadedHighDensityRoute[] = []
    const portPoints: PortPoint[] = []
    const obstacles: Obstacle[] = []

    for (let i = 0; i < count; i++) {
      const x = i * 5
      const y = (i % 20) * 5
      const connName = `conn_${i}`
      const portId = `pcb_port_${i}`
      netMap[`net_${i}`] = [connName, portId]
      portPoints.push({
        x,
        y,
        z: 0,
        connectionName: connName,
        pcb_port_id: portId,
      })
      routes.push({
        connectionName: connName,
        route: [
          { x, y, z: 0 },
          { x: x + 0.4, y, z: 0 },
        ],
        vias: [],
        traceThickness: 0.15,
        viaDiameter: 0.3,
        preloadedTraceIndex: i,
        preloadedRouteIndex: 0,
      })
      obstacles.push({
        type: "rect",
        layers: ["top"],
        center: { x: x + 0.2, y },
        width: 1,
        height: 1,
        connectedTo: [connName],
      })
    }

    const { connMap, getLookups, resetLookups } = createCountingConnMap(netMap)
    const withPorts = addTerminalPcbPortIds({ routes, portPoints, connMap })
    const portLookups = getLookups()

    expect(withPorts.length).toBe(count)
    expect(withPorts[0]?.startPcbPortId).toBe("pcb_port_0")
    expect(withPorts[count - 1]?.startPcbPortId).toBe(`pcb_port_${count - 1}`)
    // Indexed lookup is O(R + T) (~600 lookups), not O(R * T) (~90,300 lookups).
    expect(portLookups).toBeLessThan(count * 5)

    resetLookups()
    const nodePortPoints: NodeWithPortPoints[] = [
      {
        capacityMeshNodeId: "node_0",
        center: { x: 0, y: 0 },
        width: 10,
        height: 10,
        portPoints,
      },
    ]
    const prepared = preparePreloadedTerminalRoutes({
      fixedHdRoutes: routes,
      nodePortPoints,
      connMap,
      obstacles,
      layerCount: 2,
    })
    const totalPreparedLookups = getLookups()

    expect(prepared.every((route) => route.isThroughObstacle === true)).toBe(
      true,
    )
    // Spatial pad index only inspects local overlapping obstacles, not all O(R * O).
    expect(totalPreparedLookups).toBeLessThan(count * 12)
  })

  test("drcReadableNames indexes circuitJson once and stays accurate after array mutation", () => {
    const raw: AnyCircuitElement[] = []
    const count = 400
    for (let i = 0; i < count; i++) {
      raw.push(
        {
          type: "source_component",
          source_component_id: `sc_${i}`,
          name: `R${i}`,
          ftype: "simple_resistor",
        } as AnyCircuitElement,
        {
          type: "source_port",
          source_port_id: `sp_${i}`,
          source_component_id: `sc_${i}`,
          name: "pin1",
        } as AnyCircuitElement,
        {
          type: "pcb_port",
          pcb_port_id: `pp_${i}`,
          source_port_id: `sp_${i}`,
          pcb_component_id: `pc_${i}`,
          x: i,
          y: 0,
          layers: ["top"],
        } as AnyCircuitElement,
        {
          type: "source_trace",
          source_trace_id: `st_${i}`,
          connected_source_port_ids: [`sp_${i}`],
          connected_source_net_ids: [],
          display_name: `NET_${i}`,
        } as AnyCircuitElement,
        {
          type: "pcb_trace",
          pcb_trace_id: `pt_${i}`,
          source_trace_id: `st_${i}`,
          route: [
            { route_type: "wire", x: i, y: 0, width: 0.15, layer: "top" },
            { route_type: "wire", x: i + 1, y: 0, width: 0.15, layer: "top" },
          ],
        } as AnyCircuitElement,
      )
    }

    let elementReads = 0
    const tracked = new Proxy(raw, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && /^\d+$/.test(prop)) {
          elementReads++
        }
        return Reflect.get(target, prop, receiver)
      },
    })

    for (let i = 0; i < 100; i++) {
      expect(getDrcReadablePortName(tracked, `pp_${i}`)).toBe(`R${i}.pin1`)
      expect(getDrcReadableTraceName(tracked, `pt_${i}`)).toBe(`NET_${i}`)
      expect(getDrcReadableElementName(tracked, `pt_${i}`)).toBe(`NET_${i}`)
    }

    // One pass over 2,000 elements instead of O(Q * N) (~600,000 reads).
    expect(elementReads).toBeLessThan(raw.length * 3)

    // Pushing a new element must invalidate the cached index.
    tracked.push(
      {
        type: "source_component",
        source_component_id: "sc_new",
        name: "U99",
        ftype: "simple_chip",
      } as AnyCircuitElement,
      {
        type: "source_port",
        source_port_id: "sp_new",
        source_component_id: "sc_new",
        name: "VCC",
      } as AnyCircuitElement,
      {
        type: "pcb_port",
        pcb_port_id: "pp_new",
        source_port_id: "sp_new",
        pcb_component_id: "pc_new",
        x: 999,
        y: 0,
        layers: ["top"],
      } as AnyCircuitElement,
    )
    expect(getDrcReadablePortName(tracked, "pp_new")).toBe("U99.VCC")
  })

  test("checkTraceContinuity detects disconnected and copper-connected endpoints identically without O(E*S) blowup", () => {
    const circuitJson: AnyCircuitElement[] = [
      {
        type: "pcb_board",
        pcb_board_id: "board_0",
        center: { x: 0, y: 0 },
        width: 500,
        height: 500,
        thickness: 1.6,
        num_layers: 2,
        material: "fr4",
      } as AnyCircuitElement,
    ]
    const traceCount = 120
    for (let i = 0; i < traceCount; i++) {
      const y = i * 4
      circuitJson.push(
        {
          type: "pcb_smtpad",
          pcb_smtpad_id: `pad_a_${i}`,
          pcb_port_id: `port_a_${i}`,
          shape: "rect",
          x: 0,
          y,
          width: 0.6,
          height: 0.6,
          layer: "top",
        } as AnyCircuitElement,
        {
          type: "pcb_smtpad",
          pcb_smtpad_id: `pad_b_${i}`,
          pcb_port_id: `port_b_${i}`,
          shape: "rect",
          x: 10,
          y,
          width: 0.6,
          height: 0.6,
          layer: "top",
        } as AnyCircuitElement,
        {
          type: "pcb_trace",
          pcb_trace_id: `trace_${i}`,
          route: [
            { route_type: "wire", x: 0, y, width: 0.2, layer: "top" },
            {
              route_type: "wire",
              x: i === 5 ? 8 : 10,
              y,
              width: 0.2,
              layer: "top",
            },
          ],
        } as AnyCircuitElement,
      )
    }

    const errors = checkTraceContinuity(circuitJson)
    expect(errors.length).toBe(1)
    expect(errors[0]?.pcb_trace_error_id).toBe(
      "disconnected_endpoint_trace_5_end",
    )
  })

  test("Pipeline9RegionalFallbackSolver indexes distant immutable routes and board obstacles", () => {
    const distantCount = 250
    const netMap: Record<string, string[]> = {
      net_local: ["local_conn"],
      net_movable: ["movable_preloaded"],
    }
    const immutableHdRoutes: HighDensityRoute[] = []
    const boardObstacles: Obstacle[] = []

    for (let i = 0; i < distantCount; i++) {
      const x = 50 + i * 2
      const connName = `distant_${i}`
      netMap[`net_${connName}`] = [connName]
      immutableHdRoutes.push({
        connectionName: connName,
        route: [
          { x, y: 50, z: 0 },
          { x: x + 1, y: 50, z: 0 },
        ],
        vias: [],
        traceThickness: 0.15,
        viaDiameter: 0.3,
      })
      boardObstacles.push({
        type: "rect",
        layers: ["top", "bottom"],
        center: { x, y: 60 },
        width: 0.8,
        height: 0.8,
        connectedTo: [connName],
      })
    }

    const { connMap, getLookups, resetLookups } = createCountingConnMap(netMap)
    const solver = new Pipeline9RegionalFallbackSolver({
      nodeWithPortPoints: {
        capacityMeshNodeId: "region_0",
        center: { x: 0, y: 0 },
        width: 4,
        height: 4,
        portPoints: [],
      },
      colorMap: {},
      connMap,
      viaDiameter: 0.3,
      traceWidth: 0.15,
      obstacleMargin: 0.15,
      effort: 1,
      obstacles: [],
      boardObstacles,
      immutableHdRoutes,
      movablePreloadedConnectionNames: new Set(["movable_preloaded"]),
      viaToPadClearance: 0.15,
      layerCount: 2,
    })

    const validate = (
      solver as unknown as {
        validateCandidateRoutes: (routes: HighDensityRoute[]) => boolean
      }
    ).validateCandidateRoutes.bind(solver)

    resetLookups()
    const cleanRoute: HighDensityRoute = {
      connectionName: "movable_preloaded",
      route: [
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        { x: 1, y: 0, z: 1 },
        { x: 2, y: 0, z: 1 },
      ],
      vias: [{ x: 1, y: 0 }],
      traceThickness: 0.15,
      viaDiameter: 0.3,
    }
    expect(validate([cleanRoute])).toBe(true)
    // Spatial index skips all 250 distant routes + 250 distant obstacles.
    expect(getLookups()).toBeLessThan(20)

    // Still catches a real copper conflict against a distant immutable route.
    const conflictingRoute: HighDensityRoute = {
      connectionName: "local_conn",
      route: [
        { x: 50, y: 50, z: 0 },
        { x: 51, y: 50, z: 0 },
      ],
      vias: [],
      traceThickness: 0.15,
      viaDiameter: 0.3,
    }
    expect(validate([conflictingRoute])).toBe(false)

    // Still catches a real via-to-board-obstacle clearance conflict.
    const conflictingViaRoute: HighDensityRoute = {
      connectionName: "movable_preloaded",
      route: [
        { x: 50, y: 60, z: 0 },
        { x: 50, y: 60, z: 1 },
      ],
      vias: [{ x: 50, y: 60 }],
      traceThickness: 0.15,
      viaDiameter: 0.3,
    }
    expect(validate([conflictingViaRoute])).toBe(false)
  })
})
