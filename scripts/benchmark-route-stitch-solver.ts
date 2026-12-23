import { MultipleHighDensityRouteStitchSolver } from "lib/solvers/RouteStitchingSolver/MultipleHighDensityRouteStitchSolver"
import type { SimpleRouteConnection } from "lib/types"
import type { HighDensityIntraNodeRoute } from "lib/types/high-density-types"

const buildFixture = (connectionCount: number) => {
  const connections: SimpleRouteConnection[] = []
  const hdRoutes: HighDensityIntraNodeRoute[] = []
  for (let i = 0; i < connectionCount; i++) {
    const x = i * 2
    connections.push({
      name: `conn_${i}`,
      pointsToConnect: [
        { x, y: 0, layer: "top" },
        { x: x + 1, y: 0, layer: "top" },
      ],
    } as SimpleRouteConnection)
    hdRoutes.push({
      connectionName: `conn_${i}`,
      rootConnectionName: `conn_${i}`,
      traceThickness: 0.15,
      viaDiameter: 0.3,
      route: [
        { x, y: 0, z: 0 },
        { x: x + 1, y: 0, z: 0 },
      ],
      vias: [],
      jumpers: [],
    })
  }
  return { connections, hdRoutes }
}

const connectionCounts = [500, 1000, 2000]
const warmups = 2
const samples = 7

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

const hash = (value: unknown) =>
  new Bun.CryptoHasher("sha256").update(JSON.stringify(value)).digest("hex")

const results = []
for (const connectionCount of connectionCounts) {
  const fixtures = Array.from({ length: warmups + samples }, () =>
    buildFixture(connectionCount),
  )
  const samplesMs: number[] = []
  let outputSha256 = ""
  for (let i = 0; i < warmups + samples; i++) {
    const { connections, hdRoutes } = fixtures[i]!
    const start = performance.now()
    const solver = new MultipleHighDensityRouteStitchSolver({
      connections,
      hdRoutes,
      layerCount: 2,
    })
    const elapsed = performance.now() - start
    if (solver.unsolvedRoutes.length !== connectionCount) {
      throw new Error("Missing unsolved routes")
    }
    if (i >= warmups) {
      samplesMs.push(elapsed)
      outputSha256 = hash(
        solver.unsolvedRoutes.map((route) => ({
          connectionName: route.connectionName,
          start: route.start,
          end: route.end,
          hdRouteCount: route.hdRoutes.length,
        })),
      )
    }
  }
  results.push({
    connections: connectionCount,
    hdRoutes: connectionCount,
    medianMs: median(samplesMs),
    samplesMs,
    outputSha256,
  })
}

process.stdout.write(
  `${JSON.stringify(
    {
      bun: Bun.version,
      platform: process.platform,
      arch: process.arch,
      results,
    },
    null,
    2,
  )}\n`,
)
