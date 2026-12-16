import {
  getPrimaryId,
  getReadableNameForElement,
} from "@tscircuit/circuit-json-util"
import type {
  AnyCircuitElement,
  PcbPort,
  PcbTrace,
  SourcePort,
  SourceTrace,
} from "circuit-json"

type DrcNameIndex = {
  circuitJson: AnyCircuitElement[]
  elements: Map<string, AnyCircuitElement>
  ports: Map<string, PcbPort>
  portsBySource: Map<string, PcbPort>
  traces: Map<string, PcbTrace>
  sourcePorts: Map<string, SourcePort>
  sourceComponents: Map<
    string,
    Extract<AnyCircuitElement, { type: "source_component" }>
  >
  sourceTraces: Map<string, SourceTrace>
  traceNames: Map<SourceTrace, string>
}

/** Scope names to one check. A repair candidate can reuse IDs with new data. */
export function createDrcNameIndex(
  circuitJson: AnyCircuitElement[],
): DrcNameIndex {
  const index: DrcNameIndex = {
    circuitJson,
    elements: new Map(),
    ports: new Map(),
    portsBySource: new Map(),
    traces: new Map(),
    sourcePorts: new Map(),
    sourceComponents: new Map(),
    sourceTraces: new Map(),
    traceNames: new Map(),
  }
  // The original lookups use the first matching element, including when
  // multiple PCB ports refer to the same source port.
  for (let i = circuitJson.length - 1; i >= 0; i--) {
    const element = circuitJson[i]!
    index.elements.set(getPrimaryId(element), element)
    switch (element.type) {
      case "pcb_port":
        index.ports.set(element.pcb_port_id, element)
        index.portsBySource.set(element.source_port_id, element)
        break
      case "pcb_trace":
        index.traces.set(element.pcb_trace_id, element)
        break
      case "source_port":
        index.sourcePorts.set(element.source_port_id, element)
        break
      case "source_component":
        index.sourceComponents.set(element.source_component_id, element)
        break
      case "source_trace":
        index.sourceTraces.set(element.source_trace_id, element)
        break
    }
  }
  return index
}

const firstReadableName = (
  candidates: Array<string | null | undefined>,
  id: string,
): string => {
  for (const candidate of candidates) {
    if (
      !candidate ||
      candidate === id ||
      (id.length > 0 && candidate.includes(id))
    )
      continue
    if (/\b(?:pcb|source|schematic|subcircuit)_[a-z0-9_]+\b/i.test(candidate))
      continue
    return candidate
  }
  return ""
}

const getSourcePortName = (
  index: DrcNameIndex,
  sourcePort: SourcePort,
): string => {
  const componentId = sourcePort.source_component_id
  const component =
    componentId === undefined
      ? undefined
      : index.sourceComponents.get(componentId)
  const componentName = component
    ? firstReadableName([component.name], component.source_component_id)
    : ""
  const portName = firstReadableName(
    [
      sourcePort.name,
      sourcePort.pin_number?.toString(),
      sourcePort.port_hints?.[0],
    ],
    sourcePort.source_port_id,
  )
  if (componentName && portName) return `${componentName}.${portName}`
  return portName
}

export const getDrcReadablePortName = (
  index: DrcNameIndex,
  pcbPortId: string,
): string => {
  const port = index.ports.get(pcbPortId)
  if (!port) return "unnamed port"
  const sourcePort = index.sourcePorts.get(port.source_port_id)
  if (!sourcePort) return "unnamed port"
  return getSourcePortName(index, sourcePort) || "unnamed port"
}

export const getDrcReadableSourceTraceName = (
  index: DrcNameIndex,
  sourceTrace: SourceTrace,
): string => {
  const displayName = firstReadableName(
    [sourceTrace.display_name],
    sourceTrace.source_trace_id,
  )
  if (displayName) return displayName
  const names: string[] = []
  for (const sourcePortId of sourceTrace.connected_source_port_ids ?? []) {
    const port = index.portsBySource.get(sourcePortId)
    if (port) {
      const name = getDrcReadablePortName(index, port.pcb_port_id)
      if (name !== "unnamed port") names.push(name)
    } else {
      const sourcePort = index.sourcePorts.get(sourcePortId)
      if (!sourcePort) continue
      const name = getSourcePortName(index, sourcePort)
      if (name) names.push(name)
    }
    if (names.length === 2) return `${names[0]} to ${names[1]}`
  }
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableTraceName = (
  index: DrcNameIndex,
  pcbTraceId: string,
): string => {
  const trace = index.traces.get(pcbTraceId)
  if (!trace) return "unnamed trace"
  const sourceTrace =
    trace.source_trace_id === undefined
      ? undefined
      : index.sourceTraces.get(trace.source_trace_id)
  if (sourceTrace) {
    const cached = index.traceNames.get(sourceTrace)
    if (cached !== undefined) return cached
    const name = getDrcReadableSourceTraceName(index, sourceTrace)
    index.traceNames.set(sourceTrace, name)
    return name
  }
  const portIds = Array.from(
    new Set(
      trace.route.flatMap((point) =>
        point.route_type === "wire"
          ? [point.start_pcb_port_id, point.end_pcb_port_id].filter(
              (id): id is string => Boolean(id),
            )
          : [],
      ),
    ),
  )
  const names = portIds
    .map((id) => getDrcReadablePortName(index, id))
    .filter((name) => name !== "unnamed port")
  if (names.length >= 2) return `${names[0]} to ${names[1]}`
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableElementName = (
  index: DrcNameIndex,
  elementId: string,
): string => {
  const element = index.elements.get(elementId)
  if (!element) return "unnamed element"
  if (
    (element.type === "pcb_component" ||
      element.type === "schematic_component") &&
    element.source_component_id !== undefined
  ) {
    const component = index.sourceComponents.get(element.source_component_id)
    if (component)
      return (
        firstReadableName([component.name], component.source_component_id) ||
        "unnamed component"
      )
  }
  if (
    (element.type === "pcb_smtpad" || element.type === "pcb_plated_hole") &&
    element.pcb_port_id
  ) {
    const portName = getDrcReadablePortName(index, element.pcb_port_id)
    if (portName !== "unnamed port") return portName
  }
  if (element.type === "pcb_trace")
    return getDrcReadableTraceName(index, elementId)
  const labels: Partial<Record<AnyCircuitElement["type"], string>> = {
    pcb_smtpad: "SMD pad",
    pcb_plated_hole: "through-hole pad",
    pcb_via: "via",
    pcb_hole: "hole",
    pcb_bend: "bend",
    pcb_stiffener: "stiffener",
    pcb_keepout: "keepout",
    pcb_cutout: "cutout",
    pcb_copper_pour: "copper pour",
  }
  const label =
    labels[element.type] ??
    element.type.replace(/^(pcb|source|schematic)_/, "").replaceAll("_", " ")
  return (
    firstReadableName(
      [
        "name" in element ? element.name : undefined,
        "description" in element ? element.description : undefined,
        getReadableNameForElement(index.circuitJson, element),
      ],
      elementId,
    ) || `unnamed ${label}`
  )
}
