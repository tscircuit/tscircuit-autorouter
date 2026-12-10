import type { SerializedHyperGraph } from "@tscircuit/hypergraph"

/** One crossing of a kept route, on the ports of the new graph. */
export type SeededRouteAssignment = {
  region: SerializedHyperGraph["regions"][number]
  regionPort1Id: string
  regionPort2Id: string
}
