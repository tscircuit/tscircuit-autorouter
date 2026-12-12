import type { AnyCircuitElement } from "circuit-json"
import type { Pipeline9AutoroutingDrcResult } from "./createPipeline9AutoroutingDrcEvaluator"

type Finding = Pipeline9AutoroutingDrcResult["errors"][number]

function getClearanceOperands(error: Finding): unknown[] {
  if (Array.isArray(error.clearance_element_ids)) {
    return error.clearance_element_ids
  }
  // Both runs use the same board and fixed obstacles. On a fixed-copper via
  // finding, the via is the operand even when its owning trace changes width.
  if (typeof error.actual_board_edge_clearance === "number") {
    return [error.pcb_trace_id]
  }
  if (typeof error.actual_clearance !== "number") return []
  if (error.drc_source === "fixed_copper") {
    return [error.pcb_via_id ?? error.pcb_trace_id]
  }
  switch (error.type) {
    case "pcb_via_trace_clearance_error":
      return [error.pcb_via_id, error.pcb_trace_id]
    case "pcb_pad_trace_clearance_error":
      return [error.pcb_pad_id, error.pcb_trace_id]
    case "pcb_via_clearance_error":
      return Array.isArray(error.pcb_via_ids) ? error.pcb_via_ids : []
    case "pcb_pad_pad_clearance_error":
    case "pcb_placement_error":
      return Array.isArray(error.pcb_pad_ids) ? error.pcb_pad_ids : []
    default:
      return []
  }
}

function indexPhysicalElements(elements: AnyCircuitElement[]) {
  const byId = new Map<string, AnyCircuitElement | undefined>()
  for (const element of elements) {
    const id = Reflect.get(element, `${element.type}_id`)
    if (typeof id !== "string") continue
    // Ambiguous identities cannot establish that both operands are unchanged.
    byId.set(id, byId.has(id) ? undefined : element)
  }
  return byId
}

/** A width edit may keep an existing clearance finding only on unchanged copper. */
export function hasOnlyUnchangedClearanceFindings(
  previous: Pipeline9AutoroutingDrcResult,
  candidate: Pipeline9AutoroutingDrcResult,
): boolean {
  const previousFindings = new Set(
    previous.errors.map((error) => JSON.stringify(error)),
  )
  const before = indexPhysicalElements(previous.circuitJson)
  const after = indexPhysicalElements(candidate.circuitJson)
  const unchanged = new Map<string, boolean>()
  const isUnchanged = (id: unknown): boolean => {
    if (typeof id !== "string") return false
    if (!unchanged.has(id)) {
      const original = before.get(id)
      const proposed = after.get(id)
      unchanged.set(
        id,
        original !== undefined &&
          proposed !== undefined &&
          JSON.stringify(original) === JSON.stringify(proposed),
      )
    }
    return unchanged.get(id)!
  }
  return candidate.errors.every((error) => {
    const operands = getClearanceOperands(error)
    return (
      operands.length > 0 &&
      previousFindings.has(JSON.stringify(error)) &&
      operands.every(isUnchanged)
    )
  })
}
