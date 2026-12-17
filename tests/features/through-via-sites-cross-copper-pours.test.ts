import { expect, test } from "bun:test"
import { createViaSiteSampler } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/createViaSiteSampler"
import type { CapacityMeshNode, SimpleRouteJson } from "lib/types"
import { getConnectivityMapFromSimpleRouteJson } from "lib/utils/getConnectivityMapFromSimpleRouteJson"

test("through-via sites cross pours while keeping clearance from physical pads", (): void => {
  const input: SimpleRouteJson = {
    layerCount: 8,
    minTraceWidth: 0.1,
    minViaEdgeToPadEdgeClearance: 0.1,
    bounds: { minX: -2, maxX: 2, minY: -2, maxY: 2 },
    connections: [],
    obstacles: [
      ...["inner1", "inner4", "inner6"].map((layer) => ({
        type: "rect" as const,
        layers: [layer],
        center: { x: 0, y: 0 },
        width: 4,
        height: 4,
        connectedTo: ["GND"],
        isCopperPour: true,
      })),
      {
        type: "rect",
        layers: ["inner4"],
        center: { x: 0.8, y: 0.8 },
        width: 0.2,
        height: 0.2,
        connectedTo: ["foreign_pad"],
      },
    ],
  }
  const original = structuredClone(input)
  const node: CapacityMeshNode = {
    capacityMeshNodeId: "signal_layers",
    center: { x: 0, y: 0 },
    width: 2,
    height: 2,
    layer: "top",
    availableZ: [0, 2, 3, 5, 7],
  }
  const sample = createViaSiteSampler({
    srj: input,
    connMap: getConnectivityMapFromSimpleRouteJson(input),
    viaDiameter: 0.3,
  })(node)
  expect(sample?.hasViaSite).toBeTrue()

  const blocked = structuredClone(input)
  blocked.obstacles[3] = {
    ...blocked.obstacles[3]!,
    center: { x: 0, y: 0 },
    width: 4,
    height: 4,
  }
  const blockedSample = createViaSiteSampler({
    srj: blocked,
    connMap: getConnectivityMapFromSimpleRouteJson(blocked),
    viaDiameter: 0.3,
  })(node)
  expect(blockedSample?.hasViaSite).toBeFalse()
  expect(input).toEqual(original)
})
