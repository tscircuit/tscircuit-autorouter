import { expect, test } from "bun:test"
import { evaluatePipeline9FinalClearance } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/evaluatePipeline9FinalClearance"
import type { SimpleRouteJson, SimplifiedPcbTraces } from "lib/types"

test("evaluatePipeline9FinalClearance rejects via copper that violates board-edge clearance while wires pass", (): void => {
  const rectangularSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    minViaDiameter: 0.6,
    minBoardEdgeClearance: 0.2,
    bounds: { minX: -5, maxX: 5, minY: -4, maxY: 4 },
    obstacles: [],
    connections: [
      {
        name: "conn_via_edge_violation",
        pointsToConnect: [
          { x: 4.6, y: -1.5, layer: "top" },
          { x: 4.6, y: 1.5, layer: "bottom" },
        ],
      },
      {
        name: "conn_via_edge_compliant",
        pointsToConnect: [
          { x: -4.4, y: -1.5, layer: "top" },
          { x: -4.4, y: 1.5, layer: "bottom" },
        ],
      },
    ],
  }

  // Adjacent 0.1mm wires at x=4.6 sit 0.35mm from the right edge (>= 0.2mm),
  // whereas the 0.6mm via (radius 0.3mm) centered 0.4mm from x=5 leaves only
  // 0.1mm copper-to-board-edge clearance (< 0.2mm).
  const rectangularTraces: SimplifiedPcbTraces = [
    {
      type: "pcb_trace",
      pcb_trace_id: "trace_via_edge_violation",
      connection_name: "conn_via_edge_violation",
      route: [
        { route_type: "wire", x: 4.6, y: -1.5, width: 0.1, layer: "top" },
        { route_type: "wire", x: 4.6, y: 0, width: 0.1, layer: "top" },
        {
          route_type: "via",
          x: 4.6,
          y: 0,
          from_layer: "top",
          to_layer: "bottom",
          via_diameter: 0.6,
          via_hole_diameter: 0.3,
        },
        { route_type: "wire", x: 4.6, y: 0, width: 0.1, layer: "bottom" },
        { route_type: "wire", x: 4.6, y: 1.5, width: 0.1, layer: "bottom" },
      ],
    },
    {
      type: "pcb_trace",
      pcb_trace_id: "trace_via_edge_compliant",
      connection_name: "conn_via_edge_compliant",
      route: [
        { route_type: "wire", x: -4.4, y: -1.5, width: 0.1, layer: "top" },
        { route_type: "wire", x: -4.4, y: 0, width: 0.1, layer: "top" },
        {
          route_type: "via",
          x: -4.4,
          y: 0,
          from_layer: "top",
          to_layer: "bottom",
          via_diameter: 0.6,
          via_hole_diameter: 0.3,
        },
        { route_type: "wire", x: -4.4, y: 0, width: 0.1, layer: "bottom" },
        { route_type: "wire", x: -4.4, y: 1.5, width: 0.1, layer: "bottom" },
      ],
    },
  ]

  const rectResult = evaluatePipeline9FinalClearance({
    originalSrj: rectangularSrj,
    srjWithPointPairs: rectangularSrj,
    routedTraces: rectangularTraces,
  })

  expect(rectResult.unroutedConnectionNames).toEqual([
    "conn_via_edge_violation",
  ])
  expect(
    rectResult.compliantTraces.map((trace) => trace.connection_name),
  ).toEqual(["conn_via_edge_compliant"])
  expect(rectResult.violations).toHaveLength(1)
  expect(rectResult.violations[0]?.location).toEqual({ x: 4.6, y: 0 })
  expect(rectResult.violations[0]?.actualClearance).toBeCloseTo(0.1, 6)
  expect(rectResult.violations[0]?.minimumClearance).toBe(0.2)
  expect(rectResult.errorMessage).toContain("conn_via_edge_violation")

  // Verify polygonal outline chamfer and off-board vias are also rejected.
  const polygonSrj: SimpleRouteJson = {
    layerCount: 2,
    minTraceWidth: 0.1,
    minViaDiameter: 0.6,
    minBoardEdgeClearance: 0.2,
    bounds: { minX: -3, maxX: 3, minY: -3, maxY: 3 },
    outline: [
      { x: -3, y: -3 },
      { x: 3, y: -3 },
      { x: 3, y: -1 },
      { x: -1, y: 3 },
      { x: -3, y: 3 },
    ],
    obstacles: [],
    connections: [
      {
        name: "conn_chamfer_via",
        pointsToConnect: [
          { x: 0.5, y: 0.9, layer: "top" },
          { x: -1.5, y: 0.9, layer: "bottom" },
        ],
      },
      {
        name: "conn_offboard_via",
        pointsToConnect: [
          { x: 2.2, y: 2.2, layer: "top" },
          { x: 2.2, y: 2.2, layer: "bottom" },
        ],
      },
    ],
  }

  // Distance from (0.5, 0.9) to chamfer line x + y = 2 is 0.6 / sqrt(2) ~= 0.424mm:
  // 0.1mm wire passes (0.374mm >= 0.2mm), 0.6mm via fails (0.124mm < 0.2mm).
  const polygonTraces: SimplifiedPcbTraces = [
    {
      type: "pcb_trace",
      pcb_trace_id: "trace_chamfer_via",
      connection_name: "conn_chamfer_via",
      route: [
        { route_type: "wire", x: -1.5, y: 0.9, width: 0.1, layer: "top" },
        { route_type: "wire", x: 0.5, y: 0.9, width: 0.1, layer: "top" },
        {
          route_type: "via",
          x: 0.5,
          y: 0.9,
          from_layer: "top",
          to_layer: "bottom",
          via_diameter: 0.6,
          via_hole_diameter: 0.3,
        },
        { route_type: "wire", x: 0.5, y: 0.9, width: 0.1, layer: "bottom" },
        { route_type: "wire", x: -1.5, y: 0.9, width: 0.1, layer: "bottom" },
      ],
    },
    {
      type: "pcb_trace",
      pcb_trace_id: "trace_offboard_via",
      connection_name: "conn_offboard_via",
      route: [
        {
          route_type: "via",
          x: 2.2,
          y: 2.2,
          from_layer: "top",
          to_layer: "bottom",
          via_diameter: 0.6,
          via_hole_diameter: 0.3,
        },
      ],
    },
  ]

  const polygonResult = evaluatePipeline9FinalClearance({
    originalSrj: polygonSrj,
    srjWithPointPairs: polygonSrj,
    routedTraces: polygonTraces,
  })

  expect(polygonResult.unroutedConnectionNames).toEqual([
    "conn_chamfer_via",
    "conn_offboard_via",
  ])
  expect(polygonResult.compliantTraces).toEqual([])
  const chamferViolation = polygonResult.violations.find(
    (violation) => violation.connectionName === "conn_chamfer_via",
  )
  const offboardViolation = polygonResult.violations.find(
    (violation) => violation.connectionName === "conn_offboard_via",
  )
  expect(chamferViolation?.actualClearance).toBeLessThan(0.2)
  expect(chamferViolation?.actualClearance).toBeGreaterThan(0.1)
  expect(offboardViolation?.actualClearance).toBeLessThan(0)
})
