import { expect, test } from "bun:test"
import defaults from "../../fixtures/features/portpointpathing/tinyhypergraph-port-bridge-repro-input.json"
import { TinyHypergraphPortPointPathingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/TinyHypergraphPortPointPathingSolver"
import type {
  HgPortPointPathingSolverParams,
  RegionHg,
  RegionPortHg,
} from "lib/solvers/PortPointPathingSolver/hgportpointpathingsolver/types"

test("a conducting multilayer terminal can enter the connected lower-layer cells", (): void => {
  const regions: RegionHg[] = [
    { id: "start_top", x: 0, z: 0, width: 2 },
    { id: "start_dead_end", x: -2, z: 0, width: 2 },
    { id: "end_top", x: 4, z: 0, width: 2 },
    { id: "end_dead_end", x: 6, z: 0, width: 2 },
    { id: "start_bottom", x: 0, z: 1, width: 4 },
    { id: "end_bottom", x: 4, z: 1, width: 4 },
  ].map(({ id, x, z, width }) => ({
    regionId: id,
    d: {
      capacityMeshNodeId: id,
      center: { x, y: 0 },
      width,
      height: 2,
      availableZ: [z],
      layer: `z${z}`,
    },
    ports: [],
  }))
  const ports: RegionPortHg[] = []
  for (const [first, second, x, z] of [
    [0, 1, -1, 0],
    [2, 3, 5, 0],
    [4, 5, 2, 1],
  ]) {
    const region1 = regions[first]!
    const region2 = regions[second]!
    const portId = `port_${first}_${second}`
    const port: RegionPortHg = {
      portId,
      region1,
      region2,
      d: {
        portId,
        x,
        y: 0,
        z,
        distToCentermostPortOnZ: 0,
        regions: [region1, region2],
      },
    }
    ports.push(port)
    region1.ports.push(port)
    region2.ports.push(port)
  }
  const params: HgPortPointPathingSolverParams = {
    graph: { regions, ports },
    layerCount: 2,
    effort: 1,
    minViaPadDiameter: 0.3,
    flags: { FORCE_CENTER_FIRST: true, RIPPING_ENABLED: true },
    weights: defaults.weights,
    connections: [
      {
        connectionId: "SIGNAL",
        mutuallyConnectedNetworkId: "SIGNAL",
        startRegion: regions[0]!,
        endRegion: regions[2]!,
        simpleRouteConnection: {
          name: "SIGNAL",
          pointsToConnect: [
            { x: 0, y: 0, layers: ["top", "bottom"] },
            { x: 4, y: 0, layers: ["top", "bottom"] },
          ],
        },
      },
    ],
  }
  const solver = new TinyHypergraphPortPointPathingSolver(params)
  solver.solve()
  expect(solver.solved, solver.error ?? undefined).toBe(true)
  const nodes = solver.getOutput().nodesWithPortPoints
  const terminals = nodes
    .flatMap((node) => node.portPoints)
    .filter((point) => point.x === 0 || point.x === 4)
  expect(terminals.some((point) => point.x === 0 && point.z === 1)).toBe(true)
  expect(terminals.some((point) => point.x === 4 && point.z === 1)).toBe(true)
  expect(
    nodes.every((node) =>
      regions.some((region) => region.regionId === node.capacityMeshNodeId),
    ),
  ).toBe(true)
  const singleLayer = structuredClone(params)
  singleLayer.connections[0]!.simpleRouteConnection!.pointsToConnect = [
    { x: 0, y: 0, layer: "top" },
    { x: 4, y: 0, layer: "top" },
  ]
  const disconnected = new TinyHypergraphPortPointPathingSolver(singleLayer)
  disconnected.solve()
  expect(disconnected.failed).toBe(true)
  expect(disconnected.error).toContain("Static reachability precheck failed")
})
