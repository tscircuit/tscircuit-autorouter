import { expect, test } from "bun:test"
import { evaluatePipeline9FinalClearance } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/evaluatePipeline9FinalClearance"
import type { SimpleRouteJson, SimplifiedPcbTraces } from "lib/types"

test("evaluatePipeline9FinalClearance maps encoded preloaded-wire via overlap back to the routed trace", (): void => {
  const inputSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.15,
    minViaDiameter: 0.6,
    minTraceToPadEdgeClearance: 0.15,
    bounds: { minX: -5, maxX: 5, minY: -4, maxY: 4 },
    obstacles: [
      {
        type: "rect",
        layers: ["top"],
        center: { x: -3, y: 0 },
        width: 0.5,
        height: 0.5,
        connectedTo: ["preloaded_net", "port_pre_1"],
      },
      {
        type: "rect",
        layers: ["top"],
        center: { x: 3, y: 0 },
        width: 0.5,
        height: 0.5,
        connectedTo: ["preloaded_net", "port_pre_2"],
      },
      {
        type: "rect",
        layers: ["bottom"],
        center: { x: -2, y: -2 },
        width: 0.5,
        height: 0.5,
        connectedTo: ["conn_via_short", "port_short_1"],
      },
      {
        type: "rect",
        layers: ["bottom"],
        center: { x: 2, y: -2 },
        width: 0.5,
        height: 0.5,
        connectedTo: ["conn_via_short", "port_short_2"],
      },
      {
        type: "rect",
        layers: ["bottom"],
        center: { x: -3, y: 2.5 },
        width: 0.5,
        height: 0.5,
        connectedTo: ["conn_clean", "port_clean_1"],
      },
      {
        type: "rect",
        layers: ["bottom"],
        center: { x: 3, y: 2.5 },
        width: 0.5,
        height: 0.5,
        connectedTo: ["conn_clean", "port_clean_2"],
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "preloaded_trace_0",
        connection_name: "preloaded_net",
        isFixed: true,
        route: [
          { route_type: "wire", x: -3, y: 0, width: 0.2, layer: "top" },
          { route_type: "wire", x: 3, y: 0, width: 0.2, layer: "top" },
        ],
      },
    ],
    connections: [
      {
        name: "conn_via_short",
        pointsToConnect: [
          { x: -2, y: -2, layer: "bottom", pcb_port_id: "port_short_1" },
          { x: 2, y: -2, layer: "bottom", pcb_port_id: "port_short_2" },
        ],
      },
      {
        name: "conn_clean",
        pointsToConnect: [
          { x: -3, y: 2.5, layer: "bottom", pcb_port_id: "port_clean_1" },
          { x: 3, y: 2.5, layer: "bottom", pcb_port_id: "port_clean_2" },
        ],
      },
    ],
  }

  // Routed wires stay on bottom so only the routed via overlaps the top-layer
  // preloaded wire, producing an overlap_<preloadedTraceId>_<viaId> error.
  const routedTraces: SimplifiedPcbTraces = [
    {
      type: "pcb_trace",
      pcb_trace_id: "routed_trace_short",
      connection_name: "conn_via_short",
      route: [
        { route_type: "wire", x: -2, y: -2, width: 0.15, layer: "bottom" },
        { route_type: "wire", x: 0, y: 0, width: 0.15, layer: "bottom" },
        {
          route_type: "via",
          x: 0,
          y: 0,
          from_layer: "bottom",
          to_layer: "top",
          via_diameter: 0.6,
          via_hole_diameter: 0.3,
        },
        { route_type: "wire", x: 0, y: 0, width: 0.15, layer: "bottom" },
        { route_type: "wire", x: 2, y: -2, width: 0.15, layer: "bottom" },
      ],
    },
    {
      type: "pcb_trace",
      pcb_trace_id: "routed_trace_clean",
      connection_name: "conn_clean",
      route: [
        { route_type: "wire", x: -3, y: 2.5, width: 0.15, layer: "bottom" },
        { route_type: "wire", x: 3, y: 2.5, width: 0.15, layer: "bottom" },
      ],
    },
  ]

  const result = evaluatePipeline9FinalClearance({
    originalSrj: inputSrj,
    srjWithPointPairs: inputSrj,
    routedTraces,
  })

  expect(result.unroutedConnectionNames).toEqual(["conn_via_short"])
  expect(result.compliantTraces.map((trace) => trace.connection_name)).toEqual([
    "conn_clean",
  ])
  expect(result.violations.length).toBeGreaterThan(0)
  expect(
    result.violations.every(
      (violation) =>
        violation.connectionName === "conn_via_short" &&
        violation.pcbTraceId === "routed_trace_short",
    ),
  ).toBe(true)
  expect(result.violations[0]?.location).toEqual({ x: 0, y: 0 })
  expect(result.errorMessage).toContain("conn_via_short")
})
