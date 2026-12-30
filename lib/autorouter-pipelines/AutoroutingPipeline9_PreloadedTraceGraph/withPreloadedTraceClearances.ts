import type { SimpleRouteJson } from "lib/types"

/**
 * Find the saved copper for one hop. A direct trace wins over a detour
 * through other branches of a loop. Only the path back to the start counts.
 */
function getSavedPath(
  neighbors: Map<string, string[]>,
  start: string,
  end: string,
): string[] {
  const parent = new Map<string, string>([[start, start]])
  const queue = [start]
  for (const id of queue) {
    if (id === end) break
    for (const next of neighbors.get(id) ?? []) {
      if (parent.has(next)) continue
      parent.set(next, id)
      queue.push(next)
    }
  }
  if (!parent.has(end)) return []
  const path: string[] = []
  for (let id = end; id !== start; id = parent.get(id)!) path.push(id)
  return path
}

/** Already connected pairs skip point-pair routing, including split traces. */
export function withPreloadedTraceClearances(
  srj: SimpleRouteJson,
): SimpleRouteJson {
  if (!srj.traces?.length) return srj
  const rules = srj.connections.filter((c) => (c.minTraceClearance ?? 0) > 0)
  if (!rules.length) return srj

  // Mirror the saved edges in getInitiallyConnectedMapFromSimpleRouteJson.
  // Keep trace IDs as nodes so we can recover the copper between two pins.
  const neighbors = new Map<string, string[]>()
  for (const { pcb_trace_id, connectsTo } of srj.traces) {
    for (const id of connectsTo ?? []) {
      if (!neighbors.has(id)) neighbors.set(id, [])
      if (!neighbors.has(pcb_trace_id)) neighbors.set(pcb_trace_id, [])
      neighbors.get(id)!.push(pcb_trace_id)
      neighbors.get(pcb_trace_id)!.push(id)
    }
  }

  const traces = srj.traces.slice()
  for (const rule of rules) {
    const gap = rule.minTraceClearance!
    const ids = rule.path?.length
      ? rule.path
      : rule.pointsToConnect.map((p) => p.pointId ?? p.pcb_port_id)
    const netWide = !rule.path?.length && ids.length > 2
    const matchByName = netWide || !ids.length || ids.includes(undefined)
    const affected = new Set<string>()
    if (ids.length === 1 && ids[0]) {
      for (const id of neighbors.get(ids[0]) ?? []) affected.add(id)
    } else if (!netWide) {
      for (let i = 1; i < ids.length; i++) {
        const from = ids[i - 1]
        const to = ids[i]
        if (!from || !to) continue
        for (const id of getSavedPath(neighbors, from, to)) affected.add(id)
      }
    }

    for (const [index, trace] of traces.entries()) {
      if (gap <= (trace.minTraceClearance ?? 0)) continue
      const bySource =
        trace.source_trace_id &&
        (trace.source_trace_id === rule.source_trace_id ||
          trace.source_trace_id === rule.name)
      const byName =
        (matchByName && trace.connection_name === rule.name) ||
        (!trace.connectsTo?.length &&
          (trace.connection_name === rule.name ||
            trace.connection_name === rule.source_trace_id))
      if (bySource || byName || affected.has(trace.pcb_trace_id)) {
        traces[index] = { ...trace, minTraceClearance: gap }
      }
    }
  }
  return { ...srj, traces }
}
