import { getDrcErrors } from "lib/testing/getDrcErrors"
import type { SimpleRouteJson, SimplifiedPcbTraces } from "lib/types"
import { combinePreloadedAndRoutedTraces } from "lib/utils/combinePreloadedAndRoutedTraces"
import {
  convertToCircuitJson,
  createPcbBoardElement,
} from "lib/utils/convertToCircuitJson"

export function assertKrtStitchesClear({
  inputSrj,
  traces,
  firstStitchIndex,
  clearance,
}: {
  inputSrj: SimpleRouteJson
  traces: SimplifiedPcbTraces
  firstStitchIndex: number
  clearance: number
}): void {
  const stitchIds = new Set(
    traces.slice(firstStitchIndex).map((trace) => trace.pcb_trace_id),
  )
  if (stitchIds.size === 0) return

  const circuitJson = convertToCircuitJson(
    inputSrj,
    combinePreloadedAndRoutedTraces(inputSrj.traces ?? [], traces),
    {
      originalSrj: inputSrj,
      includeOriginalConnections: true,
      minTraceWidth: inputSrj.minTraceWidth,
      minViaDiameter: inputSrj.minViaDiameter,
    },
  )
  circuitJson.push(
    createPcbBoardElement({
      ...inputSrj,
      minBoardEdgeClearance: inputSrj.minBoardEdgeClearance ?? 0,
    }),
  )

  // The overlap checker reports each trace pair once. Visit stitches first
  // so a conflict with an existing trace is reported against the new stitch.
  circuitJson.sort(
    (a, b) =>
      Number(b.type === "pcb_trace" && stitchIds.has(b.pcb_trace_id)) -
      Number(a.type === "pcb_trace" && stitchIds.has(a.pcb_trace_id)),
  )
  const { errors } = getDrcErrors(circuitJson, {
    traceClearance: clearance,
    holeClearance: inputSrj.minTraceToHoleEdgeClearance,
    includeTraceContinuity: false,
  })
  const error = errors.find(
    (diagnostic) =>
      "pcb_trace_id" in diagnostic &&
      typeof diagnostic.pcb_trace_id === "string" &&
      stitchIds.has(diagnostic.pcb_trace_id),
  )
  if (error) throw new Error(`Unsafe KRT stitch: ${error.message}`)
}
