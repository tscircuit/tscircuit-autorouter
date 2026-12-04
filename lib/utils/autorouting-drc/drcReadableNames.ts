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

type CircuitJsonReadableNameIndex = {
  length: number
  lastElement: AnyCircuitElement | undefined
  pcbPortById: Map<string, PcbPort>
  pcbPortBySourcePortId: Map<string, PcbPort>
  sourcePortById: Map<string, SourcePort>
  sourceComponentById: Map<string, SourceComponentElement>
  pcbTraceById: Map<string, PcbTrace>
  sourceTraceById: Map<string, SourceTrace>
  elementByPrimaryId: Map<string, AnyCircuitElement> | null
  readablePortNameById: Map<string, string>
  readableSourceTraceNameByTrace: WeakMap<SourceTrace, string>
}

const readableNameIndexCache = new WeakMap<
  AnyCircuitElement[],
  CircuitJsonReadableNameIndex
>()

const getReadableNameIndex = (
  circuitJson: AnyCircuitElement[],
): CircuitJsonReadableNameIndex => {
  const length = circuitJson.length
  const lastElement = length > 0 ? circuitJson[length - 1] : undefined
  const cached = readableNameIndexCache.get(circuitJson)
  if (
    cached &&
    cached.length === length &&
    cached.lastElement === lastElement
  ) {
    return cached
  }
  const pcbPortById = new Map<string, PcbPort>()
  const pcbPortBySourcePortId = new Map<string, PcbPort>()
  const sourcePortById = new Map<string, SourcePort>()
  const sourceComponentById = new Map<string, SourceComponentElement>()
  const pcbTraceById = new Map<string, PcbTrace>()
  const sourceTraceById = new Map<string, SourceTrace>()
  for (let i = 0; i < length; i++) {
    const element = circuitJson[i]!
    if (element.type === "pcb_port") {
      if (!pcbPortById.has(element.pcb_port_id)) {
        pcbPortById.set(element.pcb_port_id, element)
      }
      if (
        element.source_port_id &&
        !pcbPortBySourcePortId.has(element.source_port_id)
      ) {
        pcbPortBySourcePortId.set(element.source_port_id, element)
      }
    } else if (element.type === "source_port") {
      if (!sourcePortById.has(element.source_port_id)) {
        sourcePortById.set(element.source_port_id, element)
      }
    } else if (element.type === "source_component") {
      if (!sourceComponentById.has(element.source_component_id)) {
        sourceComponentById.set(element.source_component_id, element)
      }
    } else if (element.type === "pcb_trace") {
      if (!pcbTraceById.has(element.pcb_trace_id)) {
        pcbTraceById.set(element.pcb_trace_id, element)
      }
    } else if (element.type === "source_trace") {
      if (!sourceTraceById.has(element.source_trace_id)) {
        sourceTraceById.set(element.source_trace_id, element)
      }
    }
  }
  const index: CircuitJsonReadableNameIndex = {
    length,
    lastElement,
    pcbPortById,
    pcbPortBySourcePortId,
    sourcePortById,
    sourceComponentById,
    pcbTraceById,
    sourceTraceById,
    elementByPrimaryId: null,
    readablePortNameById: new Map(),
    readableSourceTraceNameByTrace: new WeakMap(),
  }
  readableNameIndexCache.set(circuitJson, index)
  return index
}

const getElementByPrimaryId = (
  circuitJson: AnyCircuitElement[],
  index: CircuitJsonReadableNameIndex,
  elementId: string,
): AnyCircuitElement | undefined => {
  if (!index.elementByPrimaryId) {
    const map = new Map<string, AnyCircuitElement>()
    for (let i = 0; i < circuitJson.length; i++) {
      const record = circuitJson[i]!
      const primaryId = getPrimaryId(record)
      if (primaryId && !map.has(primaryId)) {
        map.set(primaryId, record)
      }
    }
    index.elementByPrimaryId = map
  }
  return index.elementByPrimaryId.get(elementId)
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

export const getDrcReadablePortName = (
  circuitJson: AnyCircuitElement[],
  pcbPortId: string,
): string => {
  const index = getReadableNameIndex(circuitJson)
  const cached = index.readablePortNameById.get(pcbPortId)
  if (cached !== undefined) return cached
  const port = index.pcbPortById.get(pcbPortId)
  if (!port) {
    index.readablePortNameById.set(pcbPortId, "unnamed port")
    return "unnamed port"
  }
  const sourcePort = port.source_port_id
    ? index.sourcePortById.get(port.source_port_id)
    : undefined
  if (!sourcePort) {
    index.readablePortNameById.set(pcbPortId, "unnamed port")
    return "unnamed port"
  }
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
  const readableName =
    componentName && portName
      ? `${componentName}.${portName}`
      : portName || "unnamed port"
  index.readablePortNameById.set(pcbPortId, readableName)
  return readableName
}

export const getDrcReadableSourceTraceName = (
  circuitJson: AnyCircuitElement[],
  sourceTrace: SourceTrace,
): string => {
  const index = getReadableNameIndex(circuitJson)
  const cached = index.readableSourceTraceNameByTrace.get(sourceTrace)
  if (cached !== undefined) return cached
  const displayName = firstReadableName(
    [sourceTrace.display_name],
    sourceTrace.source_trace_id,
  )
  if (displayName) {
    index.readableSourceTraceNameByTrace.set(sourceTrace, displayName)
    return displayName
  }
  const names: string[] = []
  for (const sourcePortId of sourceTrace.connected_source_port_ids ?? []) {
    const port = index.pcbPortBySourcePortId.get(sourcePortId)
    if (port) {
      const name = getDrcReadablePortName(circuitJson, port.pcb_port_id)
      if (name !== "unnamed port") names.push(name)
    } else {
      const sourcePort = index.sourcePortById.get(sourcePortId)
      if (!sourcePort) continue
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
      if (componentName && portName) names.push(`${componentName}.${portName}`)
      else if (portName) names.push(portName)
    }
    if (names.length === 2) {
      const result = `${names[0]} to ${names[1]}`
      index.readableSourceTraceNameByTrace.set(sourceTrace, result)
      return result
    }
  }
  const result =
    names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
  index.readableSourceTraceNameByTrace.set(sourceTrace, result)
  return result
}

export const getDrcReadableTraceName = (
  circuitJson: AnyCircuitElement[],
  pcbTraceId: string,
): string => {
  const index = getReadableNameIndex(circuitJson)
  const trace = index.pcbTraceById.get(pcbTraceId)
  if (!trace) return "unnamed trace"
  const sourceTrace = trace.source_trace_id
    ? index.sourceTraceById.get(trace.source_trace_id)
    : undefined
  if (sourceTrace)
    return getDrcReadableSourceTraceName(circuitJson, sourceTrace)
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
    .map((id) => getDrcReadablePortName(circuitJson, id))
    .filter((name) => name !== "unnamed port")
  if (names.length >= 2) return `${names[0]} to ${names[1]}`
  return names.length === 1 ? `trace connected to ${names[0]}` : "unnamed trace"
}

export const getDrcReadableElementName = (
  circuitJson: AnyCircuitElement[],
  elementId: string,
): string => {
  const index = getReadableNameIndex(circuitJson)
  const element = getElementByPrimaryId(circuitJson, index, elementId)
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
    const portName = getDrcReadablePortName(circuitJson, element.pcb_port_id)
    if (portName !== "unnamed port") return portName
  }
  if (element.type === "pcb_trace")
    return getDrcReadableTraceName(circuitJson, elementId)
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
