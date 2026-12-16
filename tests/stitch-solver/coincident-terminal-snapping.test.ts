import { expect, test } from "bun:test"
import { snapIslandEndpointToNearestTerminal } from "lib/solvers/RouteStitchingSolver/routeStitchingEndpointHelpers"

test("coincident terminals snap to their own layers in either input order", (): void => {
  const top = { x: 1, y: 2, z: 0, pcb_port_id: "top" }
  const bottom = { x: 1, y: 2, z: 3, pcb_port_id: "bottom" }
  for (const terminals of [
    [top, bottom],
    [bottom, top],
  ]) {
    for (const terminal of terminals) {
      const snapped = snapIslandEndpointToNearestTerminal({
        islandEndpoint: { x: 1, y: 2, z: terminal.z },
        terminals,
      })
      expect(snapped).toBe(terminal)
    }
  }
})
