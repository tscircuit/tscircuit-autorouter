import { expect, test } from "bun:test"
import type { PcbVia } from "circuit-json"
import { AutoroutingPipelineSolver } from "lib"
import { getDrcErrors } from "lib/testing/getDrcErrors"
import { convertToCircuitJson } from "lib/testing/utils/convertToCircuitJson"
import type { SimpleRouteJson } from "lib/types"

const createDefaultFourLayerBoard = (
  allowBlindAndBuriedVias?: boolean,
): SimpleRouteJson => ({
  layerCount: 4,
  ...(allowBlindAndBuriedVias !== undefined ? { allowBlindAndBuriedVias } : {}),
  minTraceWidth: 0.15,
  minViaHoleDiameter: 0.2,
  minViaPadDiameter: 0.35,
  defaultObstacleMargin: 0.15,
  minTraceToPadEdgeClearance: 0.15,
  bounds: { minX: -5, maxX: 5, minY: -3, maxY: 3 },
  obstacles: [
    {
      obstacleId: "pad_src",
      type: "rect",
      center: { x: -4, y: 0 },
      width: 0.5,
      height: 0.5,
      layers: ["top"],
      connectedTo: ["sig", "port_src"],
      circuitJsonMetadata: {
        pcb_smtpad_id: "pad_src",
        pcb_port_id: "port_src",
      },
    },
    {
      obstacleId: "pad_dst",
      type: "rect",
      center: { x: 4, y: 0 },
      width: 0.5,
      height: 0.5,
      layers: ["inner1"],
      connectedTo: ["sig", "port_dst"],
      circuitJsonMetadata: {
        pcb_smtpad_id: "pad_dst",
        pcb_port_id: "port_dst",
      },
    },
    {
      obstacleId: "top_wall",
      type: "rect",
      center: { x: 0, y: 0 },
      width: 0.8,
      height: 5.8,
      layers: ["top"],
      connectedTo: ["blocker_top"],
    },
    {
      obstacleId: "bottom_foreign_pad",
      type: "rect",
      center: { x: -2, y: 0 },
      width: 1.4,
      height: 1.4,
      layers: ["bottom"],
      connectedTo: ["foreign_bottom"],
      circuitJsonMetadata: { pcb_smtpad_id: "bottom_foreign_pad" },
    },
  ],
  connections: [
    {
      name: "sig",
      pointsToConnect: [
        {
          x: -4,
          y: 0,
          layer: "top",
          pointId: "port_src",
          pcb_port_id: "port_src",
        },
        {
          x: 4,
          y: 0,
          layer: "inner1",
          pointId: "port_dst",
          pcb_port_id: "port_dst",
        },
      ],
    },
  ],
})

test("default 4-layer routing emits only full-stack through-hole vias and avoids bottom-layer pads", (): void => {
  const defaultInput = createDefaultFourLayerBoard(undefined)
  const defaultSolver = new AutoroutingPipelineSolver(defaultInput, {
    cacheProvider: null,
    effort: 0.2,
  })
  defaultSolver.solve()

  expect(defaultSolver.failed).toBe(false)
  expect(defaultSolver.solved).toBe(true)

  const defaultTraces = defaultSolver.getOutputSimplifiedPcbTraces()
  const defaultCircuitJson = convertToCircuitJson(
    defaultSolver.srjWithPointPairs!,
    defaultTraces,
    { originalSrj: defaultSolver.originalSrj },
  )
  const emittedVias = defaultCircuitJson.filter(
    (element): element is PcbVia => element.type === "pcb_via",
  )

  expect(emittedVias.length).toBeGreaterThan(0)
  for (const via of emittedVias) {
    expect(via.layers).toEqual(["top", "inner1", "inner2", "bottom"])
  }
  expect(getDrcErrors(defaultCircuitJson).errors).toEqual([])

  const blindInput = createDefaultFourLayerBoard(true)
  const blindSolver = new AutoroutingPipelineSolver(blindInput, {
    cacheProvider: null,
    effort: 0.2,
  })
  blindSolver.solve()

  expect(blindSolver.failed).toBe(false)
  expect(blindSolver.solved).toBe(true)

  const blindCircuitJson = convertToCircuitJson(
    blindSolver.srjWithPointPairs!,
    blindSolver.getOutputSimplifiedPcbTraces(),
    { originalSrj: blindSolver.originalSrj },
  )
  const blindVias = blindCircuitJson.filter(
    (element): element is PcbVia => element.type === "pcb_via",
  )

  expect(blindVias.length).toBeGreaterThan(0)
  expect(blindVias.some((via) => via.layers.length < 4)).toBe(true)
})
