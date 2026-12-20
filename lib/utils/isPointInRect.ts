export function isPointInRect(
  point: { x: number; y: number },
  rect: { center: { x: number; y: number }; width: number; height: number },
) {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(rect.center.x) ||
    !Number.isFinite(rect.center.y) ||
    !Number.isFinite(rect.width) ||
    !Number.isFinite(rect.height) ||
    rect.width < 0 ||
    rect.height < 0
  ) {
    return false
  }
  return (
    point.x >= rect.center.x - rect.width / 2 &&
    point.x <= rect.center.x + rect.width / 2 &&
    point.y >= rect.center.y - rect.height / 2 &&
    point.y <= rect.center.y + rect.height / 2
  )
}
