import { expect, test } from "bun:test"
import { convertToCircuitJson } from "lib/testing/utils/convertToCircuitJson"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

const emptyTraces: SimplifiedPcbTrace[] = []

test("legacy pad obstacles collect coincident connection ports in connection order", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
    connections: [
      {
        name: "net_a",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "port_a1" },
          { x: 0, y: 0, layer: "top", pcb_port_id: "port_a2" },
        ],
      },
      {
        name: "net_b",
        pointsToConnect: [{ x: 0, y: 0, layer: "top", pcb_port_id: "port_b1" }],
      },
      {
        name: "net_c",
        pointsToConnect: [{ x: 2, y: 2, layer: "top", pcb_port_id: "port_c1" }],
      },
      {
        name: "net_d",
        pointsToConnect: [
          { x: 2, y: 2, layer: "top", pcb_port_id: "port_d1" },
          { x: 2, y: 2, layer: "top", pcb_port_id: "port_d2" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        obstacleId: "legacy_pad_matching_net_b",
        layers: ["top"],
        center: { x: 0, y: 0 },
        width: 1,
        height: 1,
        connectedTo: ["net_b"],
      },
      {
        type: "rect",
        obstacleId: "legacy_pad_assignable",
        layers: ["top"],
        center: { x: 2, y: 2 },
        width: 1,
        height: 1,
        connectedTo: [],
        netIsAssignable: true,
      },
    ],
  }

  const circuitJson = convertToCircuitJson(srj, emptyTraces)
  const pads = circuitJson.filter(
    (
      element,
    ): element is Extract<
      (typeof circuitJson)[number],
      { type: "pcb_smtpad" }
    > => element.type === "pcb_smtpad",
  )

  expect(pads.map((pad) => pad.pcb_port_id)).toEqual(["port_b1", "port_c1"])
})

test("source trace connectivity ids follow obstacle array order", () => {
  const srj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -5, maxX: 5, minY: -5, maxY: 5 },
    connections: [
      {
        name: "net_a",
        pointsToConnect: [
          { x: 1, y: 1, layer: "top", pcb_port_id: "port_a1" },
          { x: 2, y: 2, layer: "top", pcb_port_id: "port_a2" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        obstacleId: "pad_first",
        layers: ["top"],
        center: { x: 1, y: 1 },
        width: 1,
        height: 1,
        connectedTo: ["net_a", "port_a1", "pad_first"],
        circuitJsonMetadata: {
          pcb_port_id: "port_a1",
          pcb_smtpad_id: "pad_first",
        },
      },
      {
        type: "rect",
        obstacleId: "pad_unrelated",
        layers: ["top"],
        center: { x: 1, y: 1 },
        width: 1,
        height: 1,
        connectedTo: ["other_net"],
      },
      {
        type: "rect",
        obstacleId: "pad_second",
        layers: ["top"],
        center: { x: 1, y: 1 },
        width: 1,
        height: 1,
        connectedTo: ["port_a2", "pad_second"],
      },
    ],
  }
  const traces: SimplifiedPcbTrace[] = [
    {
      type: "pcb_trace",
      pcb_trace_id: "trace_a",
      connection_name: "net_a",
      route: [
        {
          route_type: "wire",
          x: 1,
          y: 1,
          width: 0.1,
          layer: "top",
          start_pcb_port_id: "port_a1",
        },
        {
          route_type: "wire",
          x: 2,
          y: 2,
          width: 0.1,
          layer: "top",
          end_pcb_port_id: "port_a2",
        },
      ],
    },
  ]

  const circuitJson = convertToCircuitJson(srj, traces)
  const sourceTrace = circuitJson.find(
    (
      element,
    ): element is Extract<
      (typeof circuitJson)[number],
      { type: "source_trace" }
    > => element.type === "source_trace",
  )

  expect(sourceTrace?.connected_source_port_ids).toEqual(["port_a1", "port_a2"])
  expect(sourceTrace?.connected_source_net_ids).toEqual([
    "net_a",
    "pad_first",
    "pad_second",
  ])
})
