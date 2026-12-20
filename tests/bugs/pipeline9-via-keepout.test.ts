import { expect, test } from "bun:test"
import { runAllChecks } from "@tscircuit/checks"
import { pointToBoxDistance } from "@tscircuit/math-utils"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { splitNodesAroundViaKeepouts } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/splitNodesAroundViaKeepouts"
import type { CapacityMeshNode, Obstacle, SimpleRouteJson } from "lib/types"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"

const createIssue6067Srj = (): SimpleRouteJson => {
  const base = {
    bounds: {
      minX: -15,
      maxX: 15,
      minY: -10,
      maxY: 10,
    },
    obstacles: [
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_0",
          pcb_port_id: "pcb_port_0",
          source_component_name: "U1",
          source_port_name: "pin1",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: -2.15,
          y: 1.905,
        },
        width: 1,
        height: 0.6,
        connectedTo: [
          "pcb_smtpad_0",
          "source_trace_0",
          "source_port_0",
          "source_port_10",
          "pcb_port_0",
          "pcb_smtpad_10",
          "pcb_port_10",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_1",
          pcb_port_id: "pcb_port_1",
          source_component_name: "U1",
          source_port_name: "pin2",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: -2.15,
          y: 0.635,
        },
        width: 1,
        height: 0.6,
        connectedTo: [
          "pcb_smtpad_1",
          "source_trace_4",
          "source_port_1",
          "source_port_14",
          "pcb_port_1",
          "pcb_smtpad_14",
          "pcb_port_14",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_2",
          pcb_port_id: "pcb_port_2",
          source_component_name: "U1",
          source_port_name: "pin3",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: -2.15,
          y: -0.635,
        },
        width: 1,
        height: 0.6,
        connectedTo: ["pcb_smtpad_2", "source_port_2", "pcb_port_2"],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_3",
          pcb_port_id: "pcb_port_3",
          source_component_name: "U1",
          source_port_name: "pin4",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: -2.15,
          y: -1.905,
        },
        width: 1,
        height: 0.6,
        connectedTo: [
          "pcb_smtpad_3",
          "source_trace_2",
          "source_port_3",
          "source_port_9",
          "pcb_port_3",
          "pcb_smtpad_9",
          "pcb_port_9",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_4",
          pcb_port_id: "pcb_port_4",
          source_component_name: "U1",
          source_port_name: "pin5",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: 2.15,
          y: -1.905,
        },
        width: 1,
        height: 0.6,
        connectedTo: [
          "pcb_smtpad_4",
          "source_trace_3",
          "source_port_4",
          "source_port_13",
          "pcb_port_4",
          "pcb_smtpad_13",
          "pcb_port_13",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_5",
          pcb_port_id: "pcb_port_5",
          source_component_name: "U1",
          source_port_name: "pin6",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: 2.15,
          y: -0.635,
        },
        width: 1,
        height: 0.6,
        connectedTo: ["pcb_smtpad_5", "source_port_5", "pcb_port_5"],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_6",
          pcb_port_id: "pcb_port_6",
          source_component_name: "U1",
          source_port_name: "pin7",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: 2.15,
          y: 0.635,
        },
        width: 1,
        height: 0.6,
        connectedTo: [
          "pcb_smtpad_6",
          "source_trace_5",
          "source_port_6",
          "source_port_8",
          "pcb_port_6",
          "pcb_smtpad_8",
          "pcb_port_8",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_7",
          pcb_port_id: "pcb_port_7",
          source_component_name: "U1",
          source_port_name: "pin8",
        },
        componentId: "pcb_component_0",
        type: "rect",
        layers: ["top"],
        center: {
          x: 2.15,
          y: 1.905,
        },
        width: 1,
        height: 0.6,
        connectedTo: [
          "pcb_smtpad_7",
          "source_trace_1",
          "source_port_7",
          "source_port_12",
          "pcb_port_7",
          "pcb_smtpad_12",
          "pcb_port_12",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_8",
          pcb_port_id: "pcb_port_8",
          source_component_name: "R1",
          source_port_name: "pin1",
        },
        componentId: "pcb_component_1",
        type: "rect",
        layers: ["top"],
        center: {
          x: -10.4625,
          y: 5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: [
          "pcb_smtpad_8",
          "source_trace_5",
          "source_port_6",
          "source_port_8",
          "pcb_smtpad_6",
          "pcb_port_6",
          "pcb_port_8",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_9",
          pcb_port_id: "pcb_port_9",
          source_component_name: "R1",
          source_port_name: "pin2",
        },
        componentId: "pcb_component_1",
        type: "rect",
        layers: ["top"],
        center: {
          x: -7.5375,
          y: 5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: [
          "pcb_smtpad_9",
          "source_trace_2",
          "source_port_3",
          "source_port_9",
          "pcb_smtpad_3",
          "pcb_port_3",
          "pcb_port_9",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_10",
          pcb_port_id: "pcb_port_10",
          source_component_name: "R2",
          source_port_name: "pin1",
        },
        componentId: "pcb_component_2",
        type: "rect",
        layers: ["top"],
        center: {
          x: 7.5375,
          y: 5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: [
          "pcb_smtpad_10",
          "source_trace_0",
          "source_port_0",
          "source_port_10",
          "pcb_smtpad_0",
          "pcb_port_0",
          "pcb_port_10",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_11",
          pcb_port_id: "pcb_port_11",
          source_component_name: "R2",
          source_port_name: "pin2",
        },
        componentId: "pcb_component_2",
        type: "rect",
        layers: ["top"],
        center: {
          x: 10.4625,
          y: 5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: ["pcb_smtpad_11", "source_port_11", "pcb_port_11"],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_12",
          pcb_port_id: "pcb_port_12",
          source_component_name: "R3",
          source_port_name: "pin1",
        },
        componentId: "pcb_component_3",
        type: "rect",
        layers: ["top"],
        center: {
          x: -10.4625,
          y: -5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: [
          "pcb_smtpad_12",
          "source_trace_1",
          "source_port_7",
          "source_port_12",
          "pcb_smtpad_7",
          "pcb_port_7",
          "pcb_port_12",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_13",
          pcb_port_id: "pcb_port_13",
          source_component_name: "R3",
          source_port_name: "pin2",
        },
        componentId: "pcb_component_3",
        type: "rect",
        layers: ["top"],
        center: {
          x: -7.5375,
          y: -5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: [
          "pcb_smtpad_13",
          "source_trace_3",
          "source_port_4",
          "source_port_13",
          "pcb_smtpad_4",
          "pcb_port_4",
          "pcb_port_13",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_14",
          pcb_port_id: "pcb_port_14",
          source_component_name: "R4",
          source_port_name: "pin1",
        },
        componentId: "pcb_component_4",
        type: "rect",
        layers: ["top"],
        center: {
          x: 7.5375,
          y: -5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: [
          "pcb_smtpad_14",
          "source_trace_4",
          "source_port_1",
          "source_port_14",
          "pcb_smtpad_1",
          "pcb_port_1",
          "pcb_port_14",
        ],
      },
      {
        circuitJsonMetadata: {
          pcb_smtpad_id: "pcb_smtpad_15",
          pcb_port_id: "pcb_port_15",
          source_component_name: "R4",
          source_port_name: "pin2",
        },
        componentId: "pcb_component_4",
        type: "rect",
        layers: ["top"],
        center: {
          x: 10.4625,
          y: -5,
        },
        width: 1.125,
        height: 1.75,
        connectedTo: ["pcb_smtpad_15", "source_port_15", "pcb_port_15"],
      },
    ],
    connections: [
      {
        name: "source_trace_0",
        source_trace_id: "source_trace_0",
        nominalTraceWidth: 0.5,
        width: 0.5,
        pointsToConnect: [
          {
            x: -2.15,
            y: 1.905,
            layer: "top",
            pointId: "pcb_port_0",
            pcb_port_id: "pcb_port_0",
            port_selector: "U1.pin1",
          },
          {
            x: 7.5375,
            y: 5,
            layer: "top",
            pointId: "pcb_port_10",
            pcb_port_id: "pcb_port_10",
            port_selector: "R2.pin1",
          },
        ],
      },
      {
        name: "source_trace_1",
        source_trace_id: "source_trace_1",
        nominalTraceWidth: 0.5,
        width: 0.5,
        pointsToConnect: [
          {
            x: 2.15,
            y: 1.905,
            layer: "top",
            pointId: "pcb_port_7",
            pcb_port_id: "pcb_port_7",
            port_selector: "U1.pin8",
          },
          {
            x: -10.4625,
            y: -5,
            layer: "top",
            pointId: "pcb_port_12",
            pcb_port_id: "pcb_port_12",
            port_selector: "R3.pin1",
          },
        ],
      },
      {
        name: "source_trace_2",
        source_trace_id: "source_trace_2",
        nominalTraceWidth: 0.5,
        width: 0.5,
        pointsToConnect: [
          {
            x: -2.15,
            y: -1.905,
            layer: "top",
            pointId: "pcb_port_3",
            pcb_port_id: "pcb_port_3",
            port_selector: "U1.pin4",
          },
          {
            x: -7.5375,
            y: 5,
            layer: "top",
            pointId: "pcb_port_9",
            pcb_port_id: "pcb_port_9",
            port_selector: "R1.pin2",
          },
        ],
      },
      {
        name: "source_trace_3",
        source_trace_id: "source_trace_3",
        nominalTraceWidth: 0.5,
        width: 0.5,
        pointsToConnect: [
          {
            x: 2.15,
            y: -1.905,
            layer: "top",
            pointId: "pcb_port_4",
            pcb_port_id: "pcb_port_4",
            port_selector: "U1.pin5",
          },
          {
            x: -7.5375,
            y: -5,
            layer: "top",
            pointId: "pcb_port_13",
            pcb_port_id: "pcb_port_13",
            port_selector: "R3.pin2",
          },
        ],
      },
      {
        name: "source_trace_4",
        source_trace_id: "source_trace_4",
        nominalTraceWidth: 0.5,
        width: 0.5,
        pointsToConnect: [
          {
            x: -2.15,
            y: 0.635,
            layer: "top",
            pointId: "pcb_port_1",
            pcb_port_id: "pcb_port_1",
            port_selector: "U1.pin2",
          },
          {
            x: 7.5375,
            y: -5,
            layer: "top",
            pointId: "pcb_port_14",
            pcb_port_id: "pcb_port_14",
            port_selector: "R4.pin1",
          },
        ],
      },
      {
        name: "source_trace_5",
        source_trace_id: "source_trace_5",
        nominalTraceWidth: 0.5,
        width: 0.5,
        pointsToConnect: [
          {
            x: 2.15,
            y: 0.635,
            layer: "top",
            pointId: "pcb_port_6",
            pcb_port_id: "pcb_port_6",
            port_selector: "U1.pin7",
          },
          {
            x: -10.4625,
            y: 5,
            layer: "top",
            pointId: "pcb_port_8",
            pcb_port_id: "pcb_port_8",
            port_selector: "R1.pin1",
          },
        ],
      },
    ],
    layerCount: 2,
    allowBlindAndBuriedVias: false,
    allowViaInPad: false,
    minTraceWidth: 0.5,
    minViaDiameter: 2.2,
    minViaHoleDiameter: 0.9,
    minViaPadDiameter: 2.2,
    min_via_hole_diameter: 0.9,
    min_via_pad_diameter: 2.2,
    minTraceToPadEdgeClearance: 0.1,
    minTraceToHoleEdgeClearance: 0.2,
    minViaHoleEdgeToViaHoleEdgeClearance: 0.1,
    minPlatedHoleDrillEdgeToDrillEdgeClearance: 0.15,
    minPadEdgeToPadEdgeClearance: 0.1,
    minBoardEdgeClearance: 0.2,
  } as SimpleRouteJson
  return {
    ...base,
    obstacles: [
      ...base.obstacles,
      {
        obstacleId: "pcb_keepout_0",
        type: "rect",
        layers: ["top", "bottom"],
        center: { x: 0, y: 0 },
        width: 8,
        height: 6,
        connectedTo: [],
        isViaKeepout: true,
      },
    ],
  }
}

test("Pipeline9 keeps vias outside isViaKeepout obstacles while allowing traces through (tscircuit#6067)", async () => {
  const input = createIssue6067Srj()
  const keepout = input.obstacles.find((o) => o.isViaKeepout)!

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(input, {
    cacheProvider: null,
  })
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(solver.failed).toBe(false)

  const traces = solver.getOutputSimplifiedPcbTraces()
  expect(traces).toHaveLength(input.connections.length)

  const vias = traces.flatMap((trace) =>
    trace.route.filter((seg) => seg.route_type === "via"),
  )
  for (const via of vias) {
    const viaRadius = (via.via_diameter ?? input.minViaDiameter ?? 0.6) / 2
    const distanceToKeepout = pointToBoxDistance(
      { x: via.x, y: via.y },
      keepout,
    )
    expect(distanceToKeepout).toBeGreaterThanOrEqual(viaRadius - 1e-6)
  }

  // Confirm same-layer traces still route through the allowTraces keepout
  const wiresInsideKeepout = traces.flatMap((trace) =>
    trace.route.filter(
      (seg) =>
        seg.route_type === "wire" &&
        Math.abs(seg.x - keepout.center.x) < keepout.width / 2 &&
        Math.abs(seg.y - keepout.center.y) < keepout.height / 2,
    ),
  )
  expect(wiresInsideKeepout.length).toBeGreaterThan(0)

  // Confirm Circuit JSON emits a pcb_keepout (not a pad) and passes full DRC
  const circuitJson = convertToCircuitJson(input, traces)
  const keepoutElements = circuitJson.filter((e) => e.type === "pcb_keepout")
  expect(keepoutElements).toHaveLength(1)
  expect(keepoutElements[0]).toMatchObject({
    type: "pcb_keepout",
    allow_traces: true,
  })

  const drcErrors = await runAllChecks(circuitJson)
  expect(drcErrors).toEqual([])
})

test("splitNodesAroundViaKeepouts isolates layers inside the via-exclusion zone and preserves exterior multi-layer nodes", () => {
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "cmn_0",
    center: { x: 0, y: 0 },
    width: 10,
    height: 10,
    layer: "z0,1",
    availableZ: [0, 1],
  }
  const keepout: Obstacle = {
    obstacleId: "vk_0",
    type: "rect",
    layers: ["top", "bottom"],
    center: { x: 0, y: 0 },
    width: 2,
    height: 2,
    connectedTo: [],
    isViaKeepout: true,
  }

  const result = splitNodesAroundViaKeepouts({
    nodes: [node],
    viaKeepouts: [keepout],
    viaDiameter: 1,
    layerCount: 2,
  })

  const interiorNodes = result.filter(
    (n) => Math.abs(n.center.x) < 1.5 && Math.abs(n.center.y) < 1.5,
  )
  expect(interiorNodes).toHaveLength(2)
  expect(interiorNodes.map((n) => n.availableZ).sort()).toEqual([[0], [1]])

  const exteriorNodes = result.filter(
    (n) => Math.abs(n.center.x) >= 1.5 || Math.abs(n.center.y) >= 1.5,
  )
  expect(exteriorNodes.length).toBeGreaterThan(0)
  for (const ext of exteriorNodes) {
    expect(ext.availableZ).toEqual([0, 1])
  }
})

test("splitNodesAroundViaKeepouts preserves unblocked inner spans when blind/buried vias are allowed", () => {
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "cmn_4layer",
    center: { x: 0, y: 0 },
    width: 4,
    height: 4,
    layer: "z0,1,2,3",
    availableZ: [0, 1, 2, 3],
  }
  const topOnlyKeepout: Obstacle = {
    obstacleId: "vk_top",
    type: "rect",
    layers: ["top"],
    center: { x: 0, y: 0 },
    width: 4,
    height: 4,
    connectedTo: [],
    isViaKeepout: true,
  }

  const result = splitNodesAroundViaKeepouts({
    nodes: [node],
    viaKeepouts: [topOnlyKeepout],
    viaDiameter: 0.6,
    layerCount: 4,
    allowBlindAndBuriedVias: true,
  })

  expect(result.map((n) => n.availableZ)).toEqual([[0], [1, 2, 3]])
})
