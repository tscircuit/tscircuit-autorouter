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

type SourceComponentElement = Extract<
  AnyCircuitElement,
  { type: "source_component" }
>

interface CircuitJsonReadableNameIndex {
  length: number
  first: AnyCircuitElement | undefined
  last: AnyCircuitElement | undefined
  pcbPortById: Map<string, PcbPort>
  pcbPortBySourcePortId: Map<string, PcbPort>
  sourcePortById: Map<string, SourcePort>
  sourceComponentById: Map<string, SourceComponentElement>
  pcbTraceById: Map<string, PcbTrace>
  sourceTraceById: Map<string, SourceTrace>
  elementByPrimaryId: Map<string, AnyCircuitElement>
}

const readableNameIndexCache = new WeakMap<
  AnyCircuitElement[],
  CircuitJsonReadableNameIndex
>()

const getReadableNameIndex = (
  circuitJson: AnyCircuitElement[],
): CircuitJsonReadableNameIndex => {
  const length = circuitJson.length
  const first = length > 0 ? circuitJson[0] : undefined
  const last = length > 0 ? circuitJson[length - 1] : undefined
  const cached = readableNameIndexCache.get(circuitJson)
  if (
    cached &&
    cached.length === length &&
    cached.first === first &&
    cached.last === last
  ) {
    return cached
  }

  const pcbPortById = new Map<string, PcbPort>()
  const pcbPortBySourcePortId = new Map<string, PcbPort>()
  const sourcePortById = new Map<string, SourcePort>()
  const sourceComponentById = new Map<string, SourceComponentElement>()
  const pcbTraceById = new Map<string, PcbTrace>()
  const sourceTraceById = new Map<string, SourceTrace>()
  const elementByPrimaryId = new Map<string, AnyCircuitElement>()

  for (let i = 0; i < length; i++) {
    const element = circuitJson[i]!
    const primaryId = getPrimaryId(element)
    if (primaryId && !elementByPrimaryId.has(primaryId)) {
      elementByPrimaryId.set(primaryId, element)
    }
    switch (element.type) {
      case "pcb_port":
        if (!pcbPortById.has(element.pcb_port_id)) {
          pcbPortById.set(element.pcb_port_id, element)
        }
        if (
          element.source_port_id &&
          !pcbPortBySourcePortId.has(element.source_port_id)
        ) {
          pcbPortBySourcePortId.set(element.source_port_id, element)
        }
        break
      case "source_port":
        if (!sourcePortById.has(element.source_port_id)) {
          sourcePortById.set(element.source_port_id, element)
        }
        break
      case "source_component":
        if (!sourceComponentById.has(element.source_component_id)) {
          sourceComponentById.set(element.source_component_id, element)
        }
        break
      case "pcb_trace":
        if (!pcbTraceById.has(element.pcb_trace_id)) {
          pcbTraceById.set(element.pcb_trace_id, element)
        }
        break
      case "source_trace":
        if (!sourceTraceById.has(element.source_trace_id)) {
          sourceTraceById.set(element.source_trace_id, element)
        }
        break
    }
  }

  const index: CircuitJsonReadableNameIndex = {
    length,
    first,
    last,
    pcbPortById,
    pcbPortBySourcePortId,
    sourcePortById,
    sourceComponentById,
    pcbTraceById,
    sourceTraceById,
    elementByPrimaryId,
  }
  readableNameIndexCache.set(circuitJson, index)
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

const formatSourcePortName = (
  index: CircuitJsonReadableNameIndex,
  sourcePort: SourcePort,
): string => {
  const component = sourcePort.source_component_id
    ? index.sourceComponentById.get(sourcePort.source_component_id)
    : undefined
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

const getDrcReadablePortNameFromIndex = (
  index: CircuitJsonReadableNameIndex,
  pcbPortId: string,
): string => {
  const port = index.pcbPortById.get(pcbPortId)
  if (!port) return "unnamed port"
  const sourcePort = port.source_port_id
    ? index.sourcePortById.get(port.source_port_id)
    : undefined
  if (!sourcePort) return "unnamed port"
  return formatSourcePortName(index, sourcePort) || "unnamed port"
}

export const getDrcReadablePortName = (
  circuitJson: AnyCircuitElement[],
  pcbPortId: string,
): string =>
  getDrcReadablePortNameFromIndex(getReadableNameIndex(circuitJson), pcbPortId)

const getDrcReadableSourceTraceNameFromIndex = (
  index: CircuitJsonReadableNameIndex,
  sourceTrace: SourceTrace,
): string => {
  const displayName = firstReadableName(
    [sourceTrace.display_name],
    sourceTrace.source_trace_id,
  )
  if (displayName) return displayName
  const names: string[] = []
  for (const sourcePortId of sourceTrace.connected_source_port_ids ?? []) {
    const port = index.pcbPortBySourcePortId.get(sourcePortId)
    if (port) {
      const name = getDrcReadablePortNameFromIndex(index, port.pcb_port_id)
      if (name !== "unnamed port") names.push(name)
    } else {
      const sourcePort = index.sourcePortById.get(sourcePortId)
      if (!sourcePort) continue
      const formatted = formatSourcePortName(index, sourcePort)
      if (formatted) names.push(formatted)
    }
    if (names.length === 2) return `${names[0]} to ${names[1]}`
  }
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableSourceTraceName = (
  circuitJson: AnyCircuitElement[],
  sourceTrace: SourceTrace,
): string =>
  getDrcReadableSourceTraceNameFromIndex(
    getReadableNameIndex(circuitJson),
    sourceTrace,
  )

const getDrcReadableTraceNameFromIndex = (
  index: CircuitJsonReadableNameIndex,
  pcbTraceId: string,
): string => {
  const trace = index.pcbTraceById.get(pcbTraceId)
  if (!trace) return "unnamed trace"
  const sourceTrace = trace.source_trace_id
    ? index.sourceTraceById.get(trace.source_trace_id)
    : undefined
  if (sourceTrace)
    return getDrcReadableSourceTraceNameFromIndex(index, sourceTrace)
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
    .map((id) => getDrcReadablePortNameFromIndex(index, id))
    .filter((name) => name !== "unnamed port")
  if (names.length >= 2) return `${names[0]} to ${names[1]}`
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableTraceName = (
  circuitJson: AnyCircuitElement[],
  pcbTraceId: string,
): string =>
  getDrcReadableTraceNameFromIndex(
    getReadableNameIndex(circuitJson),
    pcbTraceId,
  )

export const getDrcReadableElementName = (
  circuitJson: AnyCircuitElement[],
  elementId: string,
): string => {
  const index = getReadableNameIndex(circuitJson)
  const element = index.elementByPrimaryId.get(elementId)
  if (!element) return "unnamed element"
  if (
    element.type === "pcb_component" ||
    element.type === "schematic_component"
  ) {
    const component = element.source_component_id
      ? index.sourceComponentById.get(element.source_component_id)
      : undefined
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
    const portName = getDrcReadablePortNameFromIndex(index, element.pcb_port_id)
    if (portName !== "unnamed port") return portName
  }
  if (element.type === "pcb_trace")
    return getDrcReadableTraceNameFromIndex(index, elementId)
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
        getReadableNameForElement(circuitJson, elementId),
      ],
      elementId,
    ) || `unnamed ${label}`
  )
}
