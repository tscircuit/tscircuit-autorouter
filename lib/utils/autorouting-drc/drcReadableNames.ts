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

export type DrcNameSource = AnyCircuitElement[] | DrcNameIndex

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

const getSourceComponent = (
  source: DrcNameSource,
  id: string | undefined,
): Extract<AnyCircuitElement, { type: "source_component" }> | undefined => {
  if (id === undefined) return undefined
  if (!Array.isArray(source)) return source.sourceComponents.get(id)
  const component = source.find(
    (e) => e.type === "source_component" && e.source_component_id === id,
  )
  return component?.type === "source_component" ? component : undefined
}

const getSourcePort = (
  source: DrcNameSource,
  id: string,
): SourcePort | undefined => {
  if (!Array.isArray(source)) return source.sourcePorts.get(id)
  const port = source.find(
    (e) => e.type === "source_port" && e.source_port_id === id,
  )
  return port?.type === "source_port" ? port : undefined
}

const getSourcePortName = (
  source: DrcNameSource,
  sourcePort: SourcePort,
): string => {
  const component = getSourceComponent(source, sourcePort.source_component_id)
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
  source: DrcNameSource,
  pcbPortId: string,
): string => {
  const port = Array.isArray(source)
    ? source.find((e) => e.type === "pcb_port" && e.pcb_port_id === pcbPortId)
    : source.ports.get(pcbPortId)
  if (port?.type !== "pcb_port") return "unnamed port"
  const sourcePort = getSourcePort(source, port.source_port_id)
  if (!sourcePort) return "unnamed port"
  return getSourcePortName(source, sourcePort) || "unnamed port"
}

export const getDrcReadableSourceTraceName = (
  source: DrcNameSource,
  sourceTrace: SourceTrace,
): string => {
  const displayName = firstReadableName(
    [sourceTrace.display_name],
    sourceTrace.source_trace_id,
  )
  if (displayName) return displayName
  const names: string[] = []
  for (const sourcePortId of sourceTrace.connected_source_port_ids ?? []) {
    const port = Array.isArray(source)
      ? source.find(
          (e) => e.type === "pcb_port" && e.source_port_id === sourcePortId,
        )
      : source.portsBySource.get(sourcePortId)
    if (port?.type === "pcb_port") {
      const name = getDrcReadablePortName(source, port.pcb_port_id)
      if (name !== "unnamed port") names.push(name)
    } else {
      const sourcePort = getSourcePort(source, sourcePortId)
      if (!sourcePort) continue
      const name = getSourcePortName(source, sourcePort)
      if (name) names.push(name)
    }
    if (names.length === 2) return `${names[0]} to ${names[1]}`
  }
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableTraceName = (
  source: DrcNameSource,
  pcbTraceId: string,
): string => {
  const trace = Array.isArray(source)
    ? source.find(
        (e) => e.type === "pcb_trace" && e.pcb_trace_id === pcbTraceId,
      )
    : source.traces.get(pcbTraceId)
  if (trace?.type !== "pcb_trace") return "unnamed trace"
  const traceId = trace.source_trace_id
  const sourceTrace = Array.isArray(source)
    ? source.find(
        (e) => e.type === "source_trace" && e.source_trace_id === traceId,
      )
    : traceId === undefined
      ? undefined
      : source.sourceTraces.get(traceId)
  if (sourceTrace?.type === "source_trace") {
    if (Array.isArray(source))
      return getDrcReadableSourceTraceName(source, sourceTrace)
    const cached = source.traceNames.get(sourceTrace)
    if (cached !== undefined) return cached
    const name = getDrcReadableSourceTraceName(source, sourceTrace)
    source.traceNames.set(sourceTrace, name)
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
    .map((id) => getDrcReadablePortName(source, id))
    .filter((name) => name !== "unnamed port")
  if (names.length >= 2) return `${names[0]} to ${names[1]}`
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableElementName = (
  source: DrcNameSource,
  elementId: string,
): string => {
  const element = Array.isArray(source)
    ? source.find((e) => getPrimaryId(e) === elementId)
    : source.elements.get(elementId)
  if (!element) return "unnamed element"
  if (
    element.type === "pcb_component" ||
    element.type === "schematic_component"
  ) {
    const component = getSourceComponent(source, element.source_component_id)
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
    const portName = getDrcReadablePortName(source, element.pcb_port_id)
    if (portName !== "unnamed port") return portName
  }
  if (element.type === "pcb_trace")
    return getDrcReadableTraceName(source, elementId)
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
        Array.isArray(source)
          ? getReadableNameForElement(source, elementId)
          : getReadableNameForElement(source.circuitJson, element),
      ],
      elementId,
    ) || `unnamed ${label}`
  )
}
