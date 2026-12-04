import { expect, test } from "bun:test"
import { checkTracesAreContiguous } from "@tscircuit/checks"
import type { AnyCircuitElement } from "circuit-json"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"
import { checkTraceContinuity } from "lib/utils/autorouting-drc/checkTraceContinuity"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

const createEscapeTrace = ({
  id,
  connectionName,
  startX,
  viaX,
  viaToLayer = "bottom",
}: {
  id: string
  connectionName: string
  startX: number
  viaX: number
  viaToLayer?: "bottom" | "inner1" | "inner2"
}): SimplifiedPcbTrace => ({
  type: "pcb_trace",
  pcb_trace_id: id,
  connection_name: connectionName,
  route: [
    { route_type: "wire", x: startX, y: 0, width: 0.15, layer: "top" },
    { route_type: "wire", x: viaX, y: 0, width: 0.15, layer: "top" },
    {
      route_type: "via",
      x: viaX,
      y: 0,
      from_layer: "top",
      to_layer: viaToLayer,
      via_diameter: 0.4,
      via_hole_diameter: 0.2,
    },
  ],
})

test("autorouting continuity recognizes native pcb_copper_pour and same-net SRJ copper pours", () => {
  const srj: SimpleRouteJson = {
    bounds: { minX: -6, maxX: 12, minY: -4, maxY: 4 },
    layerCount: 2,
    minTraceWidth: 0.15,
    minViaDiameter: 0.4,
    obstacles: [
      {
        type: "rect",
        center: { x: 0, y: 0 },
        width: 0.8,
        height: 0.8,
        layers: ["top"],
        connectedTo: ["source_net_gnd", "pcb_smtpad_a", "pcb_port_a"],
      },
      {
        type: "rect",
        center: { x: 6, y: 0 },
        width: 0.8,
        height: 0.8,
        layers: ["top"],
        connectedTo: ["source_net_gnd", "pcb_smtpad_b", "pcb_port_b"],
      },
      {
        type: "rect",
        center: { x: 3, y: 2 },
        width: 1.0,
        height: 1.0,
        layers: ["top", "bottom"],
        connectedTo: ["source_net_gnd", "pcb_plated_hole_c", "pcb_port_c"],
      },
      {
        type: "rect",
        center: { x: 0, y: -2 },
        width: 0.8,
        height: 0.8,
        layers: ["top"],
        connectedTo: ["source_trace_sig", "pcb_smtpad_sig_a", "pcb_port_sig_a"],
      },
      {
        type: "rect",
        center: { x: 6, y: -2 },
        width: 0.8,
        height: 0.8,
        layers: ["top"],
        connectedTo: ["source_trace_sig", "pcb_smtpad_sig_b", "pcb_port_sig_b"],
      },
      {
        type: "rect",
        center: { x: 3, y: 0 },
        width: 12,
        height: 6,
        layers: ["bottom"],
        connectedTo: ["source_net_gnd"],
        isCopperPour: true,
      },
    ],
    connections: [
      {
        name: "source_net_gnd",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "pcb_port_a" },
          { x: 6, y: 0, layer: "top", pcb_port_id: "pcb_port_b" },
          { x: 3, y: 2, layer: "top", pcb_port_id: "pcb_port_c" },
        ],
      },
      {
        name: "source_trace_sig",
        pointsToConnect: [
          { x: 0, y: -2, layer: "top", pcb_port_id: "pcb_port_sig_a" },
          { x: 6, y: -2, layer: "top", pcb_port_id: "pcb_port_sig_b" },
        ],
      },
    ],
  }

  // 1. Native pcb_copper_pour parity with @tscircuit/checks
  const nativeSrj: SimpleRouteJson = {
    ...srj,
    obstacles: srj.obstacles.filter(
      (obstacle) =>
        !obstacle.isCopperPour &&
        !obstacle.connectedTo.includes("source_trace_sig") &&
        !obstacle.connectedTo.includes("pcb_port_c"),
    ),
    connections: [
      {
        name: "source_net_gnd",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "pcb_port_a" },
          { x: 6, y: 0, layer: "top", pcb_port_id: "pcb_port_b" },
        ],
      },
    ],
  }
  const nativeConnectedCircuit: AnyCircuitElement[] = [
    ...convertToCircuitJson(nativeSrj, [
      createEscapeTrace({
        id: "gnd_a",
        connectionName: "source_net_gnd",
        startX: 0,
        viaX: 1,
      }),
      createEscapeTrace({
        id: "gnd_b",
        connectionName: "source_net_gnd",
        startX: 6,
        viaX: 5,
      }),
    ]),
    {
      type: "pcb_copper_pour",
      pcb_copper_pour_id: "pour_bottom",
      shape: "rect",
      layer: "bottom",
      center: { x: 3, y: 0 },
      width: 10,
      height: 4,
      covered_with_solder_mask: true,
      source_net_id: "source_net_gnd",
    },
  ]
  expect<unknown>(checkTraceContinuity(nativeConnectedCircuit)).toEqual(
    checkTracesAreContiguous(nativeConnectedCircuit),
  )
  expect(checkTraceContinuity(nativeConnectedCircuit)).toEqual([])

  // 2. SRJ isCopperPour connects same-net escape vias + plated hole directly on pour layer
  const copperPourObstacles = srj.obstacles.filter(
    (obstacle) => obstacle.isCopperPour === true,
  )
  const srjConnectivityMap = getConnectivityMapFromSimpleRouteJson(srj)
  const routedSignal: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "sig_0",
    connection_name: "source_trace_sig",
    route: [
      { route_type: "wire", x: 0, y: -2, width: 0.15, layer: "top" },
      { route_type: "wire", x: 6, y: -2, width: 0.15, layer: "top" },
    ],
  }
  const connectedCircuit = convertToCircuitJson(srj, [
    createEscapeTrace({
      id: "gnd_a",
      connectionName: "source_net_gnd",
      startX: 0,
      viaX: 1,
    }),
    createEscapeTrace({
      id: "gnd_b",
      connectionName: "source_net_gnd",
      startX: 6,
      viaX: 5,
    }),
    routedSignal,
  ])
  expect(
    checkTraceContinuity(connectedCircuit, {
      copperPourObstacles,
      srjConnectivityMap,
    }),
  ).toEqual([])

  // 3. Escape via outside the pour polygon must still report missing_connection
  const outsidePourCircuit = convertToCircuitJson(srj, [
    createEscapeTrace({
      id: "gnd_a",
      connectionName: "source_net_gnd",
      startX: 0,
      viaX: 1,
    }),
    createEscapeTrace({
      id: "gnd_b",
      connectionName: "source_net_gnd",
      startX: 6,
      viaX: 11,
    }),
    routedSignal,
  ])
  const outsideErrors = checkTraceContinuity(outsidePourCircuit, {
    copperPourObstacles,
    srjConnectivityMap,
  })
  expect(outsideErrors).toHaveLength(1)

  // 4. Different-net broken trace passing through the bottom GND pour must NOT be bridged
  const brokenForeignCircuit = convertToCircuitJson(srj, [
    createEscapeTrace({
      id: "gnd_a",
      connectionName: "source_net_gnd",
      startX: 0,
      viaX: 1,
    }),
    createEscapeTrace({
      id: "gnd_b",
      connectionName: "source_net_gnd",
      startX: 6,
      viaX: 5,
    }),
    {
      type: "pcb_trace",
      pcb_trace_id: "sig_broken_a",
      connection_name: "source_trace_sig",
      route: [
        { route_type: "wire", x: 0, y: -2, width: 0.15, layer: "top" },
        { route_type: "wire", x: 1, y: -2, width: 0.15, layer: "top" },
        {
          route_type: "via",
          x: 1,
          y: -2,
          from_layer: "top",
          to_layer: "bottom",
          via_diameter: 0.4,
          via_hole_diameter: 0.2,
        },
      ],
    },
    {
      type: "pcb_trace",
      pcb_trace_id: "sig_broken_b",
      connection_name: "source_trace_sig",
      route: [
        { route_type: "wire", x: 6, y: -2, width: 0.15, layer: "top" },
        { route_type: "wire", x: 5, y: -2, width: 0.15, layer: "top" },
        {
          route_type: "via",
          x: 5,
          y: -2,
          from_layer: "top",
          to_layer: "bottom",
          via_diameter: 0.4,
          via_hole_diameter: 0.2,
        },
      ],
    },
  ])
  const foreignErrors = checkTraceContinuity(brokenForeignCircuit, {
    copperPourObstacles,
    srjConnectivityMap,
  })
  expect(foreignErrors).toHaveLength(1)

  // 5. Disjoint same-net copper-pour islands must NOT bridge ports across the gap
  const disjointPourObstacles = [
    {
      type: "rect" as const,
      center: { x: 0.5, y: 0 },
      width: 3,
      height: 6,
      layers: ["bottom"],
      connectedTo: ["source_net_gnd"],
      isCopperPour: true,
    },
    {
      type: "rect" as const,
      center: { x: 5.5, y: 0 },
      width: 3,
      height: 6,
      layers: ["bottom"],
      connectedTo: ["source_net_gnd"],
      isCopperPour: true,
    },
  ]
  const disjointErrors = checkTraceContinuity(connectedCircuit, {
    copperPourObstacles: disjointPourObstacles,
    srjConnectivityMap,
  })
  expect(disjointErrors.length).toBeGreaterThanOrEqual(1)

  // 6. Touching same-net copper-pour strips bridge transitively across shared edges
  const touchingStripPourObstacles = [
    {
      type: "rect" as const,
      center: { x: 1.5, y: 0 },
      width: 3,
      height: 6,
      layers: ["bottom"],
      connectedTo: ["source_net_gnd"],
      isCopperPour: true,
    },
    {
      type: "rect" as const,
      center: { x: 4.5, y: 0 },
      width: 3,
      height: 6,
      layers: ["bottom"],
      connectedTo: ["source_net_gnd"],
      isCopperPour: true,
    },
  ]
  expect(
    checkTraceContinuity(connectedCircuit, {
      copperPourObstacles: touchingStripPourObstacles,
      srjConnectivityMap,
    }),
  ).toEqual([])
})
