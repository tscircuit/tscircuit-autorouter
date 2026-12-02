import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { ComponentDetectionSolver } from "lib/solvers/ComponentDetectionSolver/ComponentDetectionSolver"
import type { SimpleRouteJson } from "lib/types"

test("OrangeCrab multiplexer pad geometry in component detection", () => {
  const fixture = new URL(
    "../fixtures/orangecrab-multiplexer-pads.srj.json.gz",
    import.meta.url,
  )
  const inputSrj: SimpleRouteJson = JSON.parse(
    gunzipSync(new Uint8Array(readFileSync(fixture))).toString("utf8"),
  )
  const solver = new ComponentDetectionSolver({ inputSrj })
  solver.solve()

  expect(solver.solved).toBe(true)
  expect(
    solver.getOutput().map((component) => component.componentKind),
  ).not.toContain("bga")
  const detectedRegions = solver.rectBoundsComponentDetection!
    .visualize()
    .rects!.filter((rect) => rect.step === 2)
  expect({
    rects: [...solver.initialVisualize()!.rects!, ...detectedRegions],
  }).toMatchGraphicsSvg(import.meta.path)
})
