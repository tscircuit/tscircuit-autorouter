import { expect, test } from "bun:test"
import { getBgaEscapeHdRoutes } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/getBgaEscapeHdRoutes"
import type { SimpleRouteJson, SimplifiedPcbTrace } from "lib/types"

test("a completed BGA branch retains unrelated supplied plane drops without accepting broken new copper", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaPadDiameter: 0.3,
    minViaHoleDiameter: 0.1,
    minTraceToPadEdgeClearance: 0.1,
    minViaEdgeToPadEdgeClearance: 0.1,
    bounds: { minX: -1, maxX: 4, minY: -1, maxY: 3 },
    connections: [
      {
        name: "signal",
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pcb_port_id: "signal_start" },
          { x: 2, y: 0, layer: "top", pcb_port_id: "signal_end" },
        ],
      },
    ],
    obstacles: [
      {
        type: "rect",
        center: { x: 0, y: 0 },
        width: 0.35,
        height: 0.35,
        layers: ["top"],
        connectedTo: ["signal", "signal_start"],
        circuitJsonMetadata: {
          pcb_smtpad_id: "signal_pad_start",
          pcb_port_id: "signal_start",
        },
      },
      {
        type: "rect",
        center: { x: 2, y: 0 },
        width: 0.35,
        height: 0.35,
        layers: ["top"],
        connectedTo: ["signal", "signal_end"],
        circuitJsonMetadata: {
          pcb_smtpad_id: "signal_pad_end",
          pcb_port_id: "signal_end",
        },
      },
      {
        type: "rect",
        center: { x: 2, y: 2 },
        width: 0.5,
        height: 0.5,
        layers: ["top"],
        connectedTo: ["power", "power_pad"],
        circuitJsonMetadata: {
          pcb_smtpad_id: "power_pad",
          pcb_port_id: "power_pad",
        },
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "supplied_plane_drop",
        connection_name: "power",
        isFixed: true,
        route: [
          {
            route_type: "wire",
            x: 2,
            y: 2,
            layer: "top",
            width: 0.1,
            start_pcb_port_id: "power_pad",
          },
          { route_type: "wire", x: 2.5, y: 2, layer: "top", width: 0.1 },
          {
            route_type: "via",
            x: 2.5,
            y: 2,
            from_layer: "top",
            to_layer: "inner1",
            via_diameter: 0.3,
            via_hole_diameter: 0.1,
          },
          { route_type: "wire", x: 2.5, y: 2, layer: "inner1", width: 0.1 },
        ],
      },
    ],
  }
  const trace: SimplifiedPcbTrace = {
    type: "pcb_trace",
    pcb_trace_id: "new_signal",
    connection_name: "signal",
    route: [
      {
        route_type: "wire",
        x: 0,
        y: 0,
        layer: "top",
        width: 0.1,
        start_pcb_port_id: "signal_start",
      },
      {
        route_type: "wire",
        x: 2,
        y: 0,
        layer: "top",
        width: 0.1,
        end_pcb_port_id: "signal_end",
      },
    ],
  }
  const original = structuredClone(input)
  expect(
    getBgaEscapeHdRoutes({
      inputSrj: input,
      pointPairs: input.connections,
      traces: [trace],
    }),
  ).toHaveLength(1)
  const broken = structuredClone(trace)
  broken.route[1] = {
    route_type: "wire",
    x: 2,
    y: 0.8,
    layer: "top",
    width: 0.1,
    end_pcb_port_id: "signal_end",
  }
  expect(
    getBgaEscapeHdRoutes({
      inputSrj: input,
      pointPairs: input.connections,
      traces: [broken],
    }),
  ).toBeUndefined()
  const brokenBarrel = structuredClone(input)
  brokenBarrel.traces![0]!.route[3] = {
    route_type: "wire",
    x: 2.5,
    y: 2,
    layer: "inner3",
    width: 0.1,
  }
  expect(
    getBgaEscapeHdRoutes({
      inputSrj: brokenBarrel,
      pointPairs: brokenBarrel.connections,
      traces: [trace],
    }),
  ).toBeUndefined()
  expect(input).toEqual(original)
})
