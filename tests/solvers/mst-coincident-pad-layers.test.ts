import { expect, test } from "bun:test"
import { buildMinimumSpanningTree } from "lib/solvers/NetToPointPairsSolver/buildMinimumSpanningTree"
import type { ConnectionPoint } from "lib/types"

test("coincident pads on different layers need an edge in the spanning tree", (): void => {
  const top = { x: 0, y: 0, layer: "top" }
  const bottom = { x: 0, y: 0, layer: "bottom" }
  const plated = { x: 2, y: 1, layers: ["top", "bottom"] }
  const pads: ConnectionPoint[] = [
    top,
    bottom,
    { ...top },
    plated,
    { ...plated, layers: ["bottom", "top"] },
  ]
  expect(buildMinimumSpanningTree(pads)).toHaveLength(1)
  const edges = buildMinimumSpanningTree(pads, { distinguishLayers: true })

  expect(edges).toHaveLength(2)
  const coincident = edges.find((edge) => edge.weight === 0)!
  expect(new Set([coincident.from.layer, coincident.to.layer])).toEqual(
    new Set(["top", "bottom"]),
  )
  expect(edges.some((edge) => edge.weight > 0)).toBeTrue()
})
