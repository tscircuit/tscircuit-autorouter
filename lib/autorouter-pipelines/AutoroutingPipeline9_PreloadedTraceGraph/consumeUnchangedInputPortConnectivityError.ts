import type { Pipeline9DrcError } from "./pipeline9JointDrcRepairUtils"

const isIdenticalErrorValue = (left: unknown, right: unknown): boolean => {
  if (typeof left === "number" || typeof right === "number") {
    return (
      typeof left === "number" &&
      typeof right === "number" &&
      Number.isFinite(left) &&
      Number.isFinite(right) &&
      Object.is(left, right)
    )
  }
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  ) {
    return left === right
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => isIdenticalErrorValue(item, right[index]))
    )
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const keys = Object.keys(leftRecord)
  if (keys.length !== Object.keys(rightRecord).length) return false
  return keys.every(
    (key) =>
      Object.hasOwn(rightRecord, key) &&
      isIdenticalErrorValue(leftRecord[key], rightRecord[key]),
  )
}

const isPortConnectivityTraceError = (
  error: Pipeline9DrcError,
  overlapPrefix: string,
): boolean =>
  error.type === "pcb_trace_error" &&
  error.drc_source === undefined &&
  error.actual_board_edge_clearance === undefined &&
  error.minimum_board_edge_clearance === undefined &&
  typeof error.pcb_trace_error_id === "string" &&
  !error.pcb_trace_error_id.startsWith(overlapPrefix) &&
  Array.isArray(error.pcb_port_ids) &&
  error.pcb_port_ids.length > 0 &&
  error.pcb_port_ids.every((portId) => typeof portId === "string")

export type UnchangedConnectivityMatchResult =
  | "matched"
  | "mismatch"
  | "not_applicable"

/**
 * Matches a pre-existing port-connectivity error against stage input at most
 * once using deep value equality (with finite numbers).
 */
export const consumeUnchangedInputPortConnectivityError = ({
  error,
  overlapPrefix,
  unmatchedErrors,
}: {
  error: Pipeline9DrcError
  overlapPrefix: string
  unmatchedErrors: Pipeline9DrcError[]
}): UnchangedConnectivityMatchResult => {
  if (!isPortConnectivityTraceError(error, overlapPrefix)) {
    return "not_applicable"
  }
  const unchangedIndex = unmatchedErrors.findIndex((original) =>
    isIdenticalErrorValue(original, error),
  )
  if (unchangedIndex === -1) return "mismatch"
  unmatchedErrors.splice(unchangedIndex, 1)
  return "matched"
}
