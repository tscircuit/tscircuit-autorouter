import { expect, test } from "bun:test"
import defaults from "../../fixtures/features/portpointpathing/tinyhypergraph-port-bridge-repro-input.json"
import { TinyHypergraphPortPointPathingSolver } from "lib/solvers/PortPointPathingSolver/tinyhypergraph/TinyHypergraphPortPointPathingSolver"
import type {
  HgPortPointPathingSolverParams,
  RegionHg,
  RegionPortHg,
} from "lib/solvers/PortPointPathingSolver/hgportpointpathingsolver/types"

function makeIndependentChains(
  scaleBudget: boolean,
): HgPortPointPathingSolverParams {
  const regions: RegionHg[] = []
  const ports: RegionPortHg[] = []
  const connections: HgPortPointPathingSolverParams["connections"] = []
  for (let row = 0; row < 65; row++) {
    const chain: RegionHg[] = []
    for (let column = 0; column < 600; column++) {
      const id = `r_${row}_${column}`
      const region: RegionHg = {
        regionId: id,
        d: {
          capacityMeshNodeId: id,
          center: { x: column + 0.5, y: row * 2 },
          width: 1,
          height: 1,
          availableZ: [0],
          layer: "top",
        },
        ports: [],
      }
      chain.push(region)
      regions.push(region)
      if (column === 0) continue
      const before = chain[column - 1]!
      const portId = `p_${row}_${column}`
      const port: RegionPortHg = {
        portId,
        region1: before,
        region2: region,
        d: {
          portId,
          x: column,
          y: row * 2,
          z: 0,
          distToCentermostPortOnZ: 0,
          regions: [before, region],
        },
      }
      if (row === 0 && column === 1) port.d._preloadedCopperNetIds = ["net_0"]
      before.ports.push(port)
      region.ports.push(port)
      ports.push(port)
    }
    const name = `net_${row}`
    connections.push({
      connectionId: name,
      mutuallyConnectedNetworkId: name,
      startRegion: chain[0]!,
      endRegion: chain.at(-1)!,
      simpleRouteConnection: {
        name,
        pointsToConnect: [
          { x: 0.5, y: row * 2, layer: "top", pcb_port_id: `start_${row}` },
          { x: 599.5, y: row * 2, layer: "top", pcb_port_id: `end_${row}` },
        ],
      },
    })
  }
  return {
    graph: { regions, ports },
    connections,
    layerCount: 1,
    effort: 0.01,
    weights: defaults.weights,
    flags: {
      FORCE_CENTER_FIRST: true,
      RIPPING_ENABLED: true,
      USE_PREPARED_PORT_POINT_ROUTING: true,
      SCALE_SOLVE_GRAPH_BUDGET_WITH_ROUTE_COUNT: scaleBudget,
    },
  }
}

test("large native graphs get enough search for a complete assignment without accepting a partial one", (): void => {
  for (const scale of [false, true]) {
    const solver = new TinyHypergraphPortPointPathingSolver(
      makeIndependentChains(scale),
    )
    // Isolate the first-assignment budget from the separate final greedy attempts.
    const options = (solver as any).tinyPipelineSolver.inputProblem
      .solveGraphOptions
    options.GREEDY_FINAL_ROUTE_ITERS = 0
    options.RIP_THRESHOLD_RAMP_ATTEMPTS = 0
    solver.solve()
    expect(solver.solved, solver.error ?? undefined).toBe(scale)
    if (scale) {
      const names = new Set(
        solver
          .getOutput()
          .nodesWithPortPoints.flatMap((node) =>
            node.portPoints.map((point) => point.connectionName),
          ),
      )
      expect(names.size).toBe(65)
    } else {
      expect(solver.failed).toBe(true)
    }
  }
})
