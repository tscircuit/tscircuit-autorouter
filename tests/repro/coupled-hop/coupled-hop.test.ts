import { expect, test } from "bun:test"
import { AutoroutingPipelineSolver } from "lib"
import type { SimpleRouteJson } from "lib/types"
import input from "./input.json" with { type: "json" }

test("C165948 keeps both contact ties and couples the downstream hop", () => {
  const srj = structuredClone(input) as SimpleRouteJson
  const solver = new AutoroutingPipelineSolver(srj, { cacheProvider: null })
  solver.solve()
  expect(solver.solved).toBe(true)
  const routes = solver._getOutputHdRoutes()
  expect(routes).toHaveLength(4)
  const lanes = srj.connections.map(({ path }) => {
    return path!.slice(1).map((to, i) => {
      const ids = [path![i], to]
      const hop = routes.find((r) =>
        ids.every((id) => id === r.startPcbPortId || id === r.endPcbPortId),
      )!
      expect(hop).toBeDefined()
      expect(hop.vias).toHaveLength(0)
      const segments = hop.route.slice(1).map((b, j) => {
        const a = hop.route[j]!
        return { a, b, length: Math.hypot(a.x - b.x, a.y - b.y) }
      })
      return {
        length: segments.reduce((sum, s) => sum + s.length, 0),
        trunk: segments.reduce((s, t) => s.length > t.length ? s : t),
        width: hop.traceThickness,
      }
    })
  })
  const [[pTie, p], [nTie, n]] = lanes
  const pair = srj.differentialPairs![0]!
  for (const run of [p, n]) {
    expect(run.trunk.length).toBeGreaterThan(8)
    expect(run.trunk.a.y).toBeCloseTo(run.trunk.b.y, 6)
  }
  const gap = Math.abs(p.trunk.a.y - n.trunk.a.y) - (p.width + n.width) / 2
  expect(gap).toBeCloseTo(pair.traceGap!, 5)
  expect(Math.abs(p.length - n.length)).toBeLessThanOrEqual(pair.lengthTolerance)
  expect(Math.abs(pTie.length + p.length - nTie.length - n.length))
    .toBeLessThanOrEqual(pair.lengthTolerance)
})
