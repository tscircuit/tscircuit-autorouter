import { join } from "node:path"
import { brotliDecompressSync } from "node:zlib"
import { AutoroutingPipelineSolver9_PreloadedTraceGraph } from "lib/autorouter-pipelines/AutoroutingPipeline9_PreloadedTraceGraph/AutoroutingPipelineSolver9_PreloadedTraceGraph"
import { getBugReportSnapshotSvg } from "lib/testing/getBugReportSnapshotSvg"
import {
  type ConnectionPoint,
  getConnectionPointLayers,
  type Obstacle,
  type SimpleRouteJson,
  type SimplifiedPcbTrace,
} from "lib/types"

// Run the full scanner pipeline, including the multi-hour copper repair pass.
// bun scripts/route-scanner-board.ts [output-directory]
const outputDir = process.argv[2] ?? "scanner-output"
const fixture = new URL(
  "../tests/fixtures/assets/issue2868-scanner-full-board.srj.json.br",
  import.meta.url,
)
const inputSrj = JSON.parse(
  brotliDecompressSync(await Bun.file(fixture).bytes()).toString("utf8"),
) as SimpleRouteJson
const solver = new AutoroutingPipelineSolver9_PreloadedTraceGraph(
  structuredClone(inputSrj),
  { cacheProvider: null },
)
// Keep a separate copy of the stitched copper for inspection while the
// board-wide clearance passes run. Only the final output goes to traces.json.
while (
  !solver.failed &&
  !solver.solved &&
  solver.getCurrentPhase() !== "globalDrcForceImproveSolver"
) {
  solver.step()
}
if (solver.traceWidthSolver?.solved) {
  const checkpoint = join(outputDir, "before-clearance-repair.json")
  await Bun.write(
    checkpoint,
    JSON.stringify(solver.getNewTracesBeforePowerExpansion()),
  )
  console.log(`Saved stitched copper before clearance repair to ${checkpoint}`)
}
solver.solve()
if (!solver.solved || solver.failed) {
  throw new Error(
    `Scanner failed in ${solver.getCurrentPhase()}: ${solver.error}`,
  )
}

const srjWithPointPairs = solver.srjWithPointPairs!
const routedTraces = solver.getOutputSimplifiedPcbTraces()
const tracesById = new Map(
  routedTraces.map((trace) => [trace.pcb_trace_id, trace]),
)
const platedPads = new Map<string, Obstacle>()
for (const pad of inputSrj.obstacles) {
  const metadata = pad.circuitJsonMetadata
  if (metadata?.pcb_plated_hole_id && metadata.pcb_port_id) {
    platedPads.set(metadata.pcb_port_id, pad)
  }
}

// Stitching may reverse a pair. A terminal via or a plated pad can also
// put the first wire on a different layer from the original terminal.
function reachesTerminal(
  step: SimplifiedPcbTrace["route"][number],
  side: "start" | "end",
  terminal: ConnectionPoint,
): boolean {
  const point = "start" in step ? step[side] : step
  const tolerance = 0.001 // mm
  const gap = Math.hypot(point.x - terminal.x, point.y - terminal.y)
  if (!Number.isFinite(gap) || gap >= tolerance) return false
  const pad = terminal.pcb_port_id && platedPads.get(terminal.pcb_port_id)
  const layers =
    pad &&
    Math.hypot(pad.center.x - point.x, pad.center.y - point.y) < tolerance
      ? pad.layers
      : getConnectionPointLayers(terminal)
  if ("layer" in step) return layers.includes(step.layer)
  if (step.route_type === "via") {
    return layers.includes(step.from_layer) || layers.includes(step.to_layer)
  }
  return layers.includes(side === "start" ? step.from_layer : step.to_layer)
}

for (const pair of srjWithPointPairs.connections) {
  const trace = tracesById.get(`${pair.name}_0`)
  if (!trace || trace.route.length < 2) {
    throw new Error(`Missing copper for ${pair.name}`)
  }
  const [a, b] = pair.pointsToConnect
  if (!a || !b || pair.pointsToConnect.length !== 2) {
    throw new Error(`Expected two terminals for ${pair.name}`)
  }
  const first = trace.route[0]!
  const last = trace.route.at(-1)!
  const forward =
    reachesTerminal(first, "start", a) && reachesTerminal(last, "end", b)
  const reversed =
    reachesTerminal(first, "start", b) && reachesTerminal(last, "end", a)
  if (!forward && !reversed) {
    throw new Error(`Copper misses a terminal for ${pair.name}`)
  }
}

await Bun.write(join(outputDir, "traces.json"), JSON.stringify(routedTraces))
await Bun.write(
  join(outputDir, "board.svg"),
  getBugReportSnapshotSvg({ inputSrj, srjWithPointPairs, routedTraces }),
)
console.log(
  `Routed ${routedTraces.length} traces. See ${outputDir}/board.svg for relaxed DRC.`,
)
