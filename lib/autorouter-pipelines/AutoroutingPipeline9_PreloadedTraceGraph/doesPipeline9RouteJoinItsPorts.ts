import type {
  HighDensityIntraNodeRoute,
  NodeWithPortPoints,
} from "lib/types/high-density-types"

/**
 * False when a route stops at one point although its connection has a port
 * elsewhere in the node, so the route does not join its ports.
 */
export function doesPipeline9RouteJoinItsPorts(
  route: HighDensityIntraNodeRoute,
  node: NodeWithPortPoints,
): boolean {
  if (route.route.length >= 2) return true
  const [point] = route.route
  if (!point) return false
  return node.portPoints
    .filter((port) => port.connectionName === route.connectionName)
    .every(
      (port) =>
        port.z === point.z &&
        Math.hypot(port.x - point.x, port.y - point.y) <= 1e-6,
    )
}
