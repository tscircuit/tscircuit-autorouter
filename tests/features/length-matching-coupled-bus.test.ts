import { expect, test } from "bun:test"
import { LengthMatchingPostProcessingSolver } from "lib/solvers/length-matching-post-processing-solver"

const createSolver = (
  member: string,
  referenceLength: number,
): LengthMatchingPostProcessingSolver => {
  const hdRoutes = [
    { name: "P", y: 0, length: 25 },
    { name: "N", y: 0.4, length: 25 },
    { name: "data", y: 6, length: 25 },
    { name: "ref", y: 12, length: referenceLength },
  ].map(({ name, y, length }) => ({
    connectionName: `${name}_hop`,
    rootConnectionName: name,
    traceThickness: 0.15,
    viaDiameter: 0.6,
    vias: [],
    route: [
      { x: 0, y, z: 0 },
      { x: length, y, z: 0 },
    ],
  }))
  return new LengthMatchingPostProcessingSolver({
    hdRoutes,
    differentialPairs: [
      { connectionNames: ["P_hop", "N_hop"], lengthTolerance: 0.01 },
    ],
    buses: [
      { busId: "bus1", connectionNames: [member, "ref"], maxLengthSkew: 0.01 },
    ],
    connections: hdRoutes.map(({ rootConnectionName, route }) => ({
      name: rootConnectionName,
      pointsToConnect: route.map(({ x, y }) => ({
        x,
        y,
        layer: "top" as const,
      })),
    })),
    obstacles: [],
    bounds: { minX: -5, maxX: 35, minY: -8, maxY: 20 },
    layerCount: 2,
  })
}

test("bus tuning cannot reshape one member of an already coupled pair", () => {
  const solver = createSolver("P", 28)
  expect(() => solver.solve()).toThrow(/bus "bus1".*coupled.*P_hop/)
  expect(solver.failed).toBe(true)
})

test("a coupled member can serve as the unchanged bus reference", () => {
  const solver = createSolver("P", 23)
  solver.solve()
  expect(solver.solved).toBe(true)
})

test("an independent bus can still be tuned alongside a coupled pair", () => {
  const solver = createSolver("data", 28)
  solver.solve()
  expect(solver.solved).toBe(true)
})
