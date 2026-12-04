import { expect, test } from "bun:test"
import type { AnyCircuitElement } from "circuit-json"
import {
  getDrcReadableElementName,
  getDrcReadablePortName,
  getDrcReadableSourceTraceName,
  getDrcReadableTraceName,
} from "lib/utils/autorouting-drc/drcReadableNames"

type PowerNetFixture = {
  circuitJson: AnyCircuitElement[]
  powerTraceId: string
  signalTraceId: string
  duplicatePortId: string
}

function buildPowerNetCircuitJson(portCount: number): PowerNetFixture {
  const circuitJson: AnyCircuitElement[] = [
    {
      type: "source_component",
      source_component_id: "src_comp_1",
      name: "U1",
      ftype: "simple_chip",
    } as AnyCircuitElement,
    {
      type: "source_port",
      source_port_id: "src_port_named_1",
      source_component_id: "src_comp_1",
      name: "VIN",
      pin_number: 1,
    } as AnyCircuitElement,
    {
      type: "source_port",
      source_port_id: "src_port_named_2",
      source_component_id: "src_comp_1",
      name: "GND",
      pin_number: 2,
    } as AnyCircuitElement,
    {
      type: "source_port",
      source_port_id: "src_port_dup_other",
      source_component_id: "src_comp_1",
      name: "ALT",
      pin_number: 3,
    } as AnyCircuitElement,
    {
      type: "pcb_port",
      pcb_port_id: "pcb_port_dup",
      source_port_id: "src_port_named_1",
      x: 0,
      y: 0,
      layers: ["top"],
    } as AnyCircuitElement,
    {
      type: "pcb_port",
      pcb_port_id: "pcb_port_dup",
      source_port_id: "src_port_dup_other",
      x: 1,
      y: 0,
      layers: ["top"],
    } as AnyCircuitElement,
    {
      type: "pcb_port",
      pcb_port_id: "pcb_port_named_2",
      source_port_id: "src_port_named_2",
      x: 2,
      y: 0,
      layers: ["top"],
    } as AnyCircuitElement,
  ]

  const powerSourcePortIds: string[] = []
  for (let i = 0; i < portCount; i++) {
    const sourcePortId = `src_port_pwr_${i}`
    powerSourcePortIds.push(sourcePortId)
    circuitJson.push({
      type: "source_port",
      source_port_id: sourcePortId,
      source_component_id: "missing_comp",
      name: "",
    } as AnyCircuitElement)
    circuitJson.push({
      type: "pcb_port",
      pcb_port_id: `pcb_port_pwr_${i}`,
      source_port_id: sourcePortId,
      x: i * 0.5,
      y: 0,
      layers: ["top"],
    } as AnyCircuitElement)
  }

  circuitJson.push(
    {
      type: "source_trace",
      source_trace_id: "src_trace_power",
      connected_source_port_ids: powerSourcePortIds,
      connected_source_net_ids: [],
    } as AnyCircuitElement,
    {
      type: "pcb_trace",
      pcb_trace_id: "pcb_trace_power",
      source_trace_id: "src_trace_power",
      route: [],
    } as AnyCircuitElement,
    {
      type: "source_trace",
      source_trace_id: "src_trace_signal",
      connected_source_port_ids: ["src_port_named_1", "src_port_named_2"],
      connected_source_net_ids: [],
    } as AnyCircuitElement,
    {
      type: "pcb_trace",
      pcb_trace_id: "pcb_trace_signal",
      source_trace_id: "src_trace_signal",
      route: [],
    } as AnyCircuitElement,
  )

  return {
    circuitJson,
    powerTraceId: "pcb_trace_power",
    signalTraceId: "pcb_trace_signal",
    duplicatePortId: "pcb_port_dup",
  }
}

test("indexed DRC readable names preserve first-match semantics, invalidate on mutation, and avoid linear rescans", (): void => {
  const { circuitJson, powerTraceId, signalTraceId, duplicatePortId } =
    buildPowerNetCircuitJson(400)

  let linearFindCalls = 0
  const originalFind = circuitJson.find.bind(circuitJson)
  circuitJson.find = ((...args: Parameters<typeof originalFind>) => {
    linearFindCalls++
    return originalFind(...args)
  }) as typeof circuitJson.find

  expect(getDrcReadablePortName(circuitJson, duplicatePortId)).toBe("U1.VIN")
  expect(getDrcReadableTraceName(circuitJson, signalTraceId)).toBe(
    "U1.VIN to U1.GND",
  )

  for (let i = 0; i < 100; i++) {
    expect(getDrcReadableTraceName(circuitJson, powerTraceId)).toBe(
      "unnamed trace",
    )
    expect(getDrcReadablePortName(circuitJson, `pcb_port_pwr_${i}`)).toBe(
      "unnamed port",
    )
  }

  const signalSourceTrace = circuitJson.find(
    (element) =>
      element.type === "source_trace" &&
      element.source_trace_id === "src_trace_signal",
  )
  expect(linearFindCalls).toBe(1)
  expect(
    getDrcReadableSourceTraceName(
      circuitJson,
      signalSourceTrace as Extract<AnyCircuitElement, { type: "source_trace" }>,
    ),
  ).toBe("U1.VIN to U1.GND")
  expect(getDrcReadableElementName(circuitJson, signalTraceId)).toBe(
    "U1.VIN to U1.GND",
  )

  circuitJson.push({
    type: "pcb_trace",
    pcb_trace_id: "pcb_trace_late",
    source_trace_id: "src_trace_signal",
    route: [],
  } as AnyCircuitElement)
  expect(getDrcReadableTraceName(circuitJson, "pcb_trace_late")).toBe(
    "U1.VIN to U1.GND",
  )
  expect(linearFindCalls).toBe(1)
})
