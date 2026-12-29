import { expect, test } from "bun:test"
import {
  HighDensityRouteSpatialIndex,
  type HighDensityRoute,
} from "lib/data-structures/HighDensityRouteSpatialIndex"

test("replacing a connection removes all its old segments and vias and keeps shared cells", (): void => {
  const route = (connectionName: string, y: number): HighDensityRoute => ({
    connectionName,
    traceThickness: 0.1,
    viaDiameter: 0.3,
    route: [
      { x: -2, y, z: 0 },
      { x: 2, y, z: 0 },
    ],
    vias: [{ x: 3, y }],
  })
  const other = route("b", 0.2)
  const index = new HighDensityRouteSpatialIndex([
    other,
    route("a", 0.1),
    route("a", 2),
  ])
  index.removeRoute("missing")
  index.removeRoute("a")
  for (const y of [3, 4]) {
    const replacement = route("a", y)
    index.addRoute(replacement)
    const expected = new HighDensityRouteSpatialIndex([other, replacement])
    for (const row of [0.1, 0.2, 2, 3, 4]) {
      for (const x of [-2, 0, 2, 3]) {
        const point = { x, y: row, z: 0 }
        expect(index.getConflictingRoutesNearPoint(point, 0.25)).toEqual(
          expected.getConflictingRoutesNearPoint(point, 0.25),
        )
      }
    }
    index.removeRoute("a")
  }
})
