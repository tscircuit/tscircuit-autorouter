import type { PcbTrace } from "circuit-json"
import type { Pipeline9AutoroutingDrcResult } from "./createPipeline9AutoroutingDrcEvaluator"

/** Widening another trace cannot affect this trace's distance to the board. */
export function hasOnlyUnchangedBoardEdgeFindings(
  previous: Pipeline9AutoroutingDrcResult,
  candidate: Pipeline9AutoroutingDrcResult,
): boolean {
  const traceGeometry = (result: Pipeline9AutoroutingDrcResult) =>
    new Map(
      result.circuitJson
        .filter((element): element is PcbTrace => element.type === "pcb_trace")
        .map((trace) => [trace.pcb_trace_id, trace.route] as const),
    )
  const before = traceGeometry(previous)
  const after = traceGeometry(candidate)
  const previousGaps = new Map(
    previous.errors.map((error) => [
      error.pcb_trace_error_id,
      error.actual_board_edge_clearance,
    ] as const),
  )
  return candidate.errors.every((error) => {
    const id = error.pcb_trace_id
    const gap = error.actual_board_edge_clearance
    if (
      typeof id !== "string" ||
      typeof gap !== "number" ||
      previousGaps.get(error.pcb_trace_error_id) !== gap
    ) {
      return false
    }
    const original = before.get(id)
    const proposed = after.get(id)
    return (
      original !== undefined &&
      proposed !== undefined &&
      JSON.stringify(original) === JSON.stringify(proposed)
    )
  })
}
