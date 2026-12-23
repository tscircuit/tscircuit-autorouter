import type {
  ConnectionPoint,
  Obstacle,
  SimpleRouteJson,
  SimplifiedPcbTrace,
} from "lib/types"
import { convertToCircuitJson } from "lib/utils/convertToCircuitJson"

const buildSrj = (connections: number): SimpleRouteJson => {
  const points: ConnectionPoint[] = []
  const obstacles: Obstacle[] = []
  const traces: SimplifiedPcbTrace[] = []

  for (let i = 0; i < connections; i++) {
    const net = `net_${i}`
    const x = (i % 40) * 2
    const y = Math.floor(i / 40) * 2
    const startPortId = `port_${i}_a`
    const endPortId = `port_${i}_b`
    points.push(
      {
        pointId: `point_${i}_a`,
        pcb_port_id: startPortId,
        x,
        y,
        layer: "top",
      },
      {
        pointId: `point_${i}_b`,
        pcb_port_id: endPortId,
        x: x + 1,
        y: y + 1,
        layer: "top",
      },
    )
    for (const [portIndex, portId, px, py] of [
      [0, startPortId, x, y],
      [1, endPortId, x + 1, y + 1],
    ] as const) {
      obstacles.push({
        type: "rect",
        obstacleId: `pad_${i}_${portIndex}`,
        center: { x: px, y: py },
        width: 0.5,
        height: 0.5,
        layers: ["top"],
        connectedTo: [net, portId],
        circuitJsonMetadata: {
          pcb_port_id: portId,
          pcb_smtpad_id: `smtpad_${i}_${portIndex}`,
        },
      })
    }
    obstacles.push({
      type: "rect",
      obstacleId: `preloaded_trace_${i}`,
      center: { x: x + 0.5, y: y + 2 },
      width: 0.1,
      height: 0.5,
      layers: ["top"],
      connectedTo: [net],
    })
    traces.push({
      type: "pcb_trace",
      pcb_trace_id: `trace_${i}`,
      connection_name: net,
      route: [
        {
          route_type: "wire",
          x,
          y,
          width: 0.1,
          layer: "top",
          start_pcb_port_id: startPortId,
        },
        {
          route_type: "wire",
          x: x + 0.25,
          y: y + 0.25,
          width: 0.1,
          layer: "top",
        },
        {
          route_type: "wire",
          x: x + 0.5,
          y: y + 0.5,
          width: 0.1,
          layer: "top",
        },
        {
          route_type: "via",
          x: x + 0.5,
          y: y + 0.5,
          from_layer: "top",
          to_layer: "bottom",
        },
        {
          route_type: "wire",
          x: x + 0.5,
          y: y + 0.5,
          width: 0.1,
          layer: "bottom",
        },
        {
          route_type: "wire",
          x: x + 1,
          y: y + 1,
          width: 0.1,
          layer: "bottom",
          end_pcb_port_id: endPortId,
        },
      ],
    })
  }

  return {
    layerCount: 2,
    minTraceWidth: 0.1,
    bounds: { minX: -10, maxX: 100, minY: -10, maxY: 100 },
    connections: Array.from({ length: connections }, (_, i) => ({
      name: `net_${i}`,
      pointsToConnect: [points[i * 2]!, points[i * 2 + 1]!],
    })),
    obstacles,
    traces: [],
  }
}

const median = (samples: number[]) => {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

const hashOutput = (value: unknown) =>
  new Bun.CryptoHasher("sha256").update(JSON.stringify(value)).digest("hex")

const fixtures = [400, 800, 1600].map((connections) => {
  const srj = buildSrj(connections)
  const routes = srj.connections.map(
    (connection, i): SimplifiedPcbTrace => ({
      type: "pcb_trace",
      pcb_trace_id: `trace_${i}`,
      connection_name: connection.name,
      route: [
        {
          route_type: "wire",
          x: connection.pointsToConnect[0]!.x,
          y: connection.pointsToConnect[0]!.y,
          width: 0.1,
          layer: "top",
          start_pcb_port_id: connection.pointsToConnect[0]!.pcb_port_id,
        },
        {
          route_type: "wire",
          x: connection.pointsToConnect[0]!.x + 0.25,
          y: connection.pointsToConnect[0]!.y + 0.25,
          width: 0.1,
          layer: "top",
        },
        {
          route_type: "via",
          x: connection.pointsToConnect[0]!.x + 0.25,
          y: connection.pointsToConnect[0]!.y + 0.25,
          from_layer: "top",
          to_layer: "bottom",
        },
        {
          route_type: "wire",
          x: connection.pointsToConnect[1]!.x,
          y: connection.pointsToConnect[1]!.y,
          width: 0.1,
          layer: "bottom",
          end_pcb_port_id: connection.pointsToConnect[1]!.pcb_port_id,
        },
      ],
    }),
  )
  return { connections, srj, routes }
})

const results = []
for (const { connections, srj, routes } of fixtures) {
  for (let i = 0; i < 2; i++) convertToCircuitJson(srj, routes)
  const samples: number[] = []
  let outputSha256 = ""
  for (let i = 0; i < 7; i++) {
    const start = performance.now()
    const output = convertToCircuitJson(srj, routes)
    samples.push(performance.now() - start)
    outputSha256 = hashOutput(output)
  }
  results.push({
    connections,
    obstacles: srj.obstacles.length,
    routes: routes.length,
    medianMs: median(samples),
    samplesMs: samples,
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
