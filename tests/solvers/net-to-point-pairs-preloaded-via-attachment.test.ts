import { expect, test } from "bun:test"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import type { SimpleRouteJson } from "lib/types"
import { getInitiallyConnectedMapFromSimpleRouteJson } from "lib/utils/get-initially-connected-map-from-simple-route-json"

test("automatic branches reuse connected vias without changing fixed copper", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -3, minY: -3, maxX: 12, maxY: 3 },
    obstacles: [],
    connections: [
      {
        name: "branch",
        __rootConnectionNames: ["clock"],
        pointsToConnect: [
          { x: 0, y: 0, layer: "top", pointId: "a", pcb_port_id: "a" },
          { x: 10, y: 0, layer: "top", pointId: "b", pcb_port_id: "b" },
        ],
      },
    ],
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "carrier",
        connection_name: "clock",
        isFixed: true,
        route: [
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
          { route_type: "wire", x: 2, y: 0, layer: "top", width: 0.1 },
          {
            route_type: "via",
            x: 2,
            y: 0,
            from_layer: "top",
            to_layer: "bottom",
            via_diameter: 0.4,
          },
          { route_type: "wire", x: 2, y: 0, layer: "bottom", width: 0.1 },
          { route_type: "wire", x: 0, y: 2, layer: "bottom", width: 0.1 },
        ],
      },
    ],
  }
  const cases: { input: SimpleRouteJson; attached: boolean }[] = [
    { input, attached: true },
    {
      input: {
        ...input,
        connections: [{ ...input.connections[0]!, minTraceClearance: 0.5 }],
      },
      attached: true,
    },
    {
      input: {
        ...input,
        connections: [
          {
            ...input.connections[0]!,
            pointsToConnect: [
              { x: 0, y: 2, layer: "bottom", pointId: "exit" },
              input.connections[0]!.pointsToConnect[1]!,
            ],
          },
        ],
      },
      attached: false,
    },
    {
      input: {
        ...input,
        traces: [{ ...input.traces![0]!, isFixed: false }],
      },
      attached: false,
    },
    {
      input: {
        ...input,
        traces: [{ ...input.traces![0]!, connection_name: "foreign" }],
      },
      attached: false,
    },
    {
      input: {
        ...input,
        connections: [{ ...input.connections[0]!, path: ["a", "b"] }],
      },
      attached: false,
    },
    {
      input: {
        ...input,
        traces: [
          {
            ...input.traces![0]!,
            route: [
              { route_type: "wire", x: -1, y: -1, layer: "top", width: 0.1 },
              ...input.traces![0]!.route.slice(1),
            ],
          },
        ],
      },
      attached: false,
    },
  ]
  for (const item of cases) {
    const original = structuredClone(item.input)
    const solver = new NetToPointPairsSolver(
      item.input,
      {},
      getInitiallyConnectedMapFromSimpleRouteJson(item.input),
    )
    solver.solve()
    expect(solver.pointPairsBeforeViaAttachments[0]!.pointsToConnect).toEqual(
      original.connections[0]!.pointsToConnect,
    )
    const output = solver.getNewSimpleRouteJson()
    expect(output.connections).toHaveLength(1)
    if (item.attached) {
      expect(output.connections[0]!.minTraceClearance).toBe(
        original.connections[0]!.minTraceClearance,
      )
      expect(solver.pathHopsByConnectionName.size).toBe(0)
      expect(output.connections[0]!.pointsToConnect[0]).toEqual({
        x: 2,
        y: 0,
        layer: "top",
        pointId: "carrier:via:2:top",
      })
    } else {
      expect(output.connections[0]!.pointsToConnect).toEqual(
        original.connections[0]!.pointsToConnect,
      )
    }
    expect(output.traces).toEqual(original.traces)
    expect(item.input).toEqual(original)
  }
})
