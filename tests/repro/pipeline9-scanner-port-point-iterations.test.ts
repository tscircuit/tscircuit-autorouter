import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { brotliDecompressSync } from "node:zlib"
import { getSvgFromGraphicsObject } from "graphics-debug"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { safeTransparentize } from "lib/solvers/colors"
import { getConnectionPointLayers, type SimpleRouteJson } from "lib/types"
import { convertSrjToGraphicsObject } from "lib/utils/convertSrjToGraphicsObject"
import { mapZToLayerName } from "lib/utils/mapZToLayerName"

// The original scanner-full-board.simple-route.json from #2868. Brotli keeps
// the repeated connectedTo arrays intact without a 46 MB fixture.
test("Pipeline 9 plans a continuous path for every pair on the six-layer scanner board", async (): Promise<void> => {
  const fixture = new URL(
    "../fixtures/assets/issue2868-scanner-full-board.srj.json.br",
    import.meta.url,
  )
  const input = brotliDecompressSync(await Bun.file(fixture).bytes()).toString(
    "utf8",
  )
  expect(createHash("sha256").update(input).digest("hex")).toBe(
    "471334fad7b86e550ad1e5b9aae796665957512c78d6cc58f58fd2f8f11d28ca",
  )
  const srj = JSON.parse(input) as SimpleRouteJson
  expect(srj.layerCount).toBe(6)
  expect(srj.connections).toHaveLength(684)
  expect(srj.obstacles).toHaveLength(3809)

  const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
    structuredClone(srj),
    { cacheProvider: null },
  )
  // Test the original exhaustion point. For the much longer copper routing
  // and design-rule check, run bun scripts/route-scanner-board.ts.
  while (
    !solver.failed &&
    !solver.solved &&
    solver.getCurrentPhase() !== "uniformPortDistributionSolver"
  ) {
    solver.step()
  }
  expect(solver.error).toBeNull()
  expect(solver.failed).toBeFalse()
  expect(solver.portPointPathingSolver?.solved).toBeTrue()

  const pairs = solver.srjWithPointPairs!.connections
  // Includes 13 pairs of opposite-side SMD pads sharing the same XY.
  expect(pairs).toHaveLength(2517)
  const crossings = Map.groupBy(
    solver.portPointPathingSolver!.getPlanSeed(),
    (step) => step.connectionId,
  )
  expect(crossings.size).toBe(pairs.length)

  const graphics = convertSrjToGraphicsObject(srj)
  graphics.points = []
  for (const pair of pairs) {
    const steps = crossings.get(pair.name)
    if (!steps) throw new Error(`Missing path for ${pair.name}`)
    const incoming = new Set(steps.map((step) => step.port2.portId))
    const first = steps.find((step) => !incoming.has(step.port1.portId))
    if (!first) throw new Error(`No starting terminal for ${pair.name}`)

    // The section solver removes loops. Two consecutive segments can then
    // be in the same region. Join them by the shared port and consume each once.
    const remaining = new Map(
      steps.map((step) => [step.port1.portId, step.port2]),
    )
    expect(remaining.size).toBe(steps.length)
    const path = [first.port1]
    while (remaining.size > 0) {
      const portId = path.at(-1)!.portId
      const next = remaining.get(portId)
      if (!next) throw new Error(`Disconnected path for ${pair.name}`)
      path.push(next)
      remaining.delete(portId)
    }

    const endpoints = [path[0]!, path.at(-1)!]
    for (const [index, point] of pair.pointsToConnect.entries()) {
      const port = endpoints[index]!
      expect(port.x).toBeCloseTo(point.x, 6)
      expect(port.y).toBeCloseTo(point.y, 6)
      expect(getConnectionPointLayers(point)).toContain(
        mapZToLayerName(port.z, srj.layerCount),
      )
    }
    graphics.lines.push({
      points: path,
      strokeColor: safeTransparentize(solver.colorMap[pair.name]!, 0.15),
      strokeWidth: srj.minTraceWidth,
    })
  }

  const svg = getSvgFromGraphicsObject(graphics, { backgroundColor: "white" })
  const caption = `<text x="320" y="622" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" font-weight="600" fill="#172554" stroke="white" stroke-width="4" paint-order="stroke">Port plan · ${crossings.size} pairs</text>`
  await expect(svg.replace("</svg>", `${caption}</svg>`)).toMatchSvgSnapshot(
    import.meta.path,
    { tolerance: 0 },
  )
})
