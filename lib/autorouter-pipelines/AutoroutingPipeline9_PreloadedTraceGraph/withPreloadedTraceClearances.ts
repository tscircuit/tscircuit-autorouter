import type { SimpleRouteJson } from "lib/types"

/**
 * Already connected pairs skip point-pair routing. Look up their copper by
 * terminal, since several branches can share the same connection name.
 */
export function withPreloadedTraceClearances(
  srj: SimpleRouteJson,
): SimpleRouteJson {
  if (!srj.traces?.length) return srj
  const rules = srj.connections.filter((c) => (c.minTraceClearance ?? 0) > 0)
  if (!rules.length) return srj

  const byPin = new Map<string, number>()
  const byPair = new Map<string, Map<string, number>>()
  const byOwner = new Map<string, number>()
  const byNet = new Map<string, number>()
  for (const rule of rules) {
    const gap = rule.minTraceClearance!
    for (const owner of [rule.name, rule.source_trace_id]) {
      if (owner) byOwner.set(owner, Math.max(byOwner.get(owner) ?? 0, gap))
    }
    const ids: (string | undefined)[] = rule.path?.length
      ? rule.path
      : rule.pointsToConnect.map((p) => p.pointId ?? p.pcb_port_id)
    if ((!rule.path && ids.length > 2) || !ids.length || ids.includes(undefined)) {
      byNet.set(rule.name, Math.max(byNet.get(rule.name) ?? 0, gap))
      continue
    }
    if (ids.length === 1) {
      byPin.set(ids[0]!, Math.max(byPin.get(ids[0]!) ?? 0, gap))
    }
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1]!
      const b = ids[i]!
      const targets = byPair.get(a) ?? new Map<string, number>()
      targets.set(b, Math.max(targets.get(b) ?? 0, gap))
      byPair.set(a, targets)
    }
  }

  const traces = srj.traces.map((trace) => {
    const [a, b] = trace.connectsTo ?? []
    const gap = a && b
      ? Math.max(
          byPin.get(a) ?? 0,
          byPin.get(b) ?? 0,
          byPair.get(a)?.get(b) ?? 0,
          byPair.get(b)?.get(a) ?? 0,
          byNet.get(trace.connection_name) ?? 0,
        )
      : byOwner.get(trace.connection_name) ?? 0
    const clearance = trace.source_trace_id
      ? Math.max(gap, byOwner.get(trace.source_trace_id) ?? 0)
      : gap
    return clearance > (trace.minTraceClearance ?? 0)
      ? { ...trace, minTraceClearance: clearance }
      : trace
  })
  return { ...srj, traces }
}
