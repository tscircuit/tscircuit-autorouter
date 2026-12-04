import { expect, test } from "bun:test"
import { getSvgFromGraphicsObject, type GraphicsObject } from "graphics-debug"
import { splitNodesWithoutThroughViaSite } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/splitNodesWithoutThroughViaSite"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { createRectFromCapacityNode } from "lib/utils/createRectFromCapacityNode"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("neighboring pad keepouts jointly prevent a fictitious through-via transition", async (): Promise<void> => {
  // Minimized from H616 N0048: board-world XY in mm, with four physical
  // layers. Neither pad alone covers this cell; their via keepouts do.
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "between-pads",
    center: { x: 0, y: 0 },
    width: 0.3,
    height: 0.3,
    availableZ: [0, 1, 2, 3],
    layer: "z0,1,2,3",
  }
  const input: SimpleRouteJson = {
    bounds: { minX: -2, maxX: 2, minY: -2, maxY: 2 },
    layerCount: 4,
    minTraceWidth: 0.08,
    minTraceToPadEdgeClearance: 0.1,
    minViaEdgeToPadEdgeClearance: 0.1,
    allowViaInPad: false,
    connections: [{ name: "signal", pointsToConnect: [] }],
    obstacles: [0.325, -0.325].map((y, index) => ({
      obstacleId: `pad-${index}`,
      type: "rect",
      shape: "circle",
      center: { x: 0, y },
      width: 0.35,
      height: 0.35,
      layers: ["top"],
      connectedTo: [index === 0 ? "signal" : "unused-pad"],
    })),
    traces: [
      {
        type: "pcb_trace",
        pcb_trace_id: "fixed-wire",
        connection_name: "foreign",
        isFixed: true,
        route: [
          { route_type: "wire", x: -1.5, y: -1, layer: "bottom", width: 0.08 },
          { route_type: "wire", x: -1, y: -1, layer: "bottom", width: 0.08 },
        ],
      },
    ],
  }
  const original = structuredClone(input)
  const graphics: GraphicsObject = {
    coordinateSystem: "cartesian",
    rects: [],
    circles: [],
    texts: [],
  }
  for (const [panel, distance] of [0.325, 0.6].entries()) {
    const srj = structuredClone(input)
    srj.obstacles.forEach((pad) => {
      pad.center.y = Math.sign(pad.center.y) * distance
    })
    const nodes = splitNodesWithoutThroughViaSite({
      nodes: [node],
      layerChangeNodeIds: new Set([node.capacityMeshNodeId]),
      srj,
      connMap: getConnectivityMapFromSimpleRouteJson(srj),
      viaDiameter: 0.35,
    })
    expect(nodes.map((part) => part.availableZ)).toEqual(
      panel === 0 ? [[0], [1], [2], [3]] : [[0, 1, 2, 3]],
    )
    expect(
      nodes.every(
        (part) =>
          part.center === node.center &&
          part.width === 0.3 &&
          part.height === 0.3,
      ),
    ).toBeTrue()
    const shift = panel * 1.5
    graphics.rects!.push({
      ...createRectFromCapacityNode(
        { ...node, center: { x: shift, y: 0 } },
        { rectMargin: 0.001, zOffset: 0 },
      ),
      label: undefined,
      stroke: "#495057",
      fill: "rgba(0,200,200,0.15)",
    })
    for (const [index, pad] of srj.obstacles.entries()) {
      graphics.circles!.push(
        {
          center: { x: shift, y: pad.center.y },
          radius: 0.175 + 0.175 + (index === 0 ? 0 : 0.1),
          fill: "rgba(255,140,0,0.12)",
          stroke: "#f59f00",
        },
        {
          center: { x: shift, y: pad.center.y },
          radius: 0.175,
          fill: "#94a3b8",
        },
      )
    }
    if (panel === 1)
      graphics.circles!.push(
        { center: { x: shift, y: 0 }, radius: 0.175, fill: "#2563eb" },
        { center: { x: shift, y: 0 }, radius: 0.075, fill: "white" },
      )
    graphics.texts!.push({
      x: shift,
      y: -1.2,
      text: panel === 0 ? "Pad union blocks via" : "Clear gap admits via",
      fontSize: 0.1,
    })
  }
  expect(input).toEqual(original)
  await expect(
    getSvgFromGraphicsObject(graphics, {
      backgroundColor: "white",
      svgWidth: 1000,
      svgHeight: 700,
    }),
  ).toMatchSvgSnapshot(import.meta.path)
})
