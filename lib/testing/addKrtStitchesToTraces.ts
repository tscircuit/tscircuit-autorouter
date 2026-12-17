import type { ConnectionPoint, SimplifiedPcbTraces } from "lib/types"

export type KrtConnectionStitch = {
  connectionName: string
  from: Extract<ConnectionPoint, { layer: string }>
  to: Extract<ConnectionPoint, { layer: string }>
}

export function addKrtStitchesToTraces({
  traces,
  stitches,
  width,
}: {
  traces: SimplifiedPcbTraces
  stitches: KrtConnectionStitch[]
  width: number
}): SimplifiedPcbTraces {
  const result = [...traces]
  const usedIds = new Set(traces.map((trace) => trace.pcb_trace_id))
  let index = 0
  for (const stitch of stitches) {
    let id: string
    do {
      id = `krt_stitch_${stitch.connectionName}_${index++}`
    } while (usedIds.has(id))
    usedIds.add(id)
    // A stitch can touch an interior terminal. Appending its points to an
    // existing polyline draws an unchecked connection from that trace's end.
    result.push({
      type: "pcb_trace",
      pcb_trace_id: id,
      connection_name: stitch.connectionName,
      route: [stitch.from, stitch.to].map((point) => ({
        route_type: "wire" as const,
        x: point.x,
        y: point.y,
        layer: point.layer,
        width,
      })),
    })
  }
  return result
}
