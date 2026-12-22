import { expect, test } from "bun:test"
import { planPreloadedBranches } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/planPreloadedBranches"
import type { SimpleRouteJson } from "lib/types"

test("a branch can reach a fixed through via from the other surface", () => {
  const a = { x: -2, y: 0, layer: "top", pcb_port_id: "a" }
  const b = { x: 2, y: 0, layer: "bottom", pcb_port_id: "b" }
  const tap = { x: 0, y: 1, layer: "bottom", pcb_port_id: "tap" }
  const input: SimpleRouteJson = {
    bounds: { minX: -5, minY: -5, maxX: 5, maxY: 5 },
    layerCount: 4,
    minTraceWidth: 0.1,
    minViaPadDiameter: 0.3,
    connections: [{ name: "clock", pointsToConnect: [a, b, tap] }],
    obstacles: [-2, -1].flatMap((x) =>
      [0, 1].map((y) => ({
        type: "rect" as const,
        shape: "circle" as const,
        componentId: "chip",
        center: { x, y },
        width: 0.36,
        height: 0.36,
        layers: ["top"],
        connectedTo: x === a.x && y === a.y ? ["clock", "a"] : [],
      })),
    ),
    traces: [
      {
        type: "pcb_trace",
        isFixed: true,
        pcb_trace_id: "lane",
        connection_name: "routed_path",
        connectsTo: ["b", "a"],
        route: [
          { route_type: "wire", ...a, width: 0.1 },
          { route_type: "wire", x: 0, y: 0, layer: "top", width: 0.1 },
          {
            route_type: "via",
            x: 0,
            y: 0,
            from_layer: "top",
            to_layer: "bottom",
            via_diameter: 0.3,
            via_hole_diameter: 0.15,
          },
          { route_type: "wire", x: 0, y: 0, layer: "bottom", width: 0.1 },
          { route_type: "wire", ...b, width: 0.1 },
        ],
      },
    ],
  }
  const before = structuredClone(input)
  const plan = planPreloadedBranches(input)
  expect(plan).toBeDefined()
  let step = plan!.next()
  while (!step.done) step = plan!.next()
  expect(step.value?.routes).toHaveLength(1)
  const branch = step.value!.routes[0]!
  expect(branch.vias).toEqual([])
  expect(branch.route.at(-1)).toMatchObject({ x: 0, y: 0, z: 3 })
  expect(input).toEqual(before)
})
