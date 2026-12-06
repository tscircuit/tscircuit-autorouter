import { describe, expect, test } from "bun:test"
import { ConnectivityMap } from "circuit-json-to-connectivity-map"
import { buildMinimumSpanningTree } from "lib/solvers/NetToPointPairsSolver/buildMinimumSpanningTree"
import { NetToPointPairsSolver } from "lib/solvers/NetToPointPairsSolver/NetToPointPairsSolver"
import type { ConnectionPoint, SimpleRouteJson } from "lib/types"
import { getConnectionPointLayers } from "lib/types"

describe("MST preserves stacked PCB ports on different layers (#2868)", () => {
  test("buildMinimumSpanningTree keeps coincident XY points distinct when getPointKey differentiates layers", () => {
    const topPad: ConnectionPoint = {
      x: 0,
      y: 0,
      layer: "top",
      pointId: "p_top",
    }
    const bottomPad: ConnectionPoint = {
      x: 0,
      y: 0,
      layer: "bottom",
      pointId: "p_bottom",
    }
    const distantTopPad: ConnectionPoint = {
      x: 5,
      y: 0,
      layer: "top",
      pointId: "p_far",
    }

    const edges = buildMinimumSpanningTree([topPad, bottomPad, distantTopPad], {
      getPointKey: (point) =>
        `${point.x},${point.y}:${[...new Set(getConnectionPointLayers(point))].sort().join(",")}`,
    })

    expect(edges.length).toBe(2)
    const connectedIds = new Set(
      edges.flatMap((edge) => [edge.from.pointId, edge.to.pointId]),
    )
    expect(connectedIds).toEqual(new Set(["p_top", "p_bottom", "p_far"]))
  })

  test("NetToPointPairsSolver emits point pairs connecting stacked top and bottom pads in a 3+ terminal net", () => {
    const srj: SimpleRouteJson = {
      layerCount: 6,
      minTraceWidth: 0.15,
      bounds: { minX: -10, maxX: 20, minY: -10, maxY: 10 },
      obstacles: [],
      connections: [
        {
          name: "GND",
          pointsToConnect: [
            {
              x: 0,
              y: 0,
              layer: "top",
              pointId: "gnd_top",
              pcb_port_id: "pp_top",
            },
            {
              x: 0,
              y: 0,
              layer: "bottom",
              pointId: "gnd_bottom",
              pcb_port_id: "pp_bottom",
            },
            {
              x: 10,
              y: 0,
              layer: "top",
              pointId: "gnd_far",
              pcb_port_id: "pp_far",
            },
          ],
        },
      ],
    }

    const solver = new NetToPointPairsSolver(srj, {}, new ConnectivityMap({}))
    solver.solve()

    expect(solver.solved).toBe(true)
    expect(solver.newConnections.length).toBe(2)

    const emittedPortIds = new Set(
      solver.newConnections.flatMap((conn) =>
        conn.pointsToConnect.map((pt) => pt.pcb_port_id),
      ),
    )
    expect(emittedPortIds).toEqual(new Set(["pp_top", "pp_bottom", "pp_far"]))
  })

  test("NetToPointPairsSolver still deduplicates truly identical same-XY same-layer points", () => {
    const srj: SimpleRouteJson = {
      layerCount: 4,
      minTraceWidth: 0.15,
      bounds: { minX: -10, maxX: 20, minY: -10, maxY: 10 },
      obstacles: [],
      connections: [
        {
          name: "VCC",
          pointsToConnect: [
            { x: 0, y: 0, layer: "top", pointId: "vcc_a" },
            { x: 0, y: 0, layer: "top", pointId: "vcc_b" },
            { x: 5, y: 0, layer: "top", pointId: "vcc_c" },
          ],
        },
      ],
    }

    const solver = new NetToPointPairsSolver(srj, {}, new ConnectivityMap({}))
    solver.solve()

    expect(solver.solved).toBe(true)
    expect(solver.newConnections.length).toBe(1)
  })
})
