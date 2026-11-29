interface Point {
  x: number
  y: number
}

export const findCircleLineIntersections = (
  circle: Point & { r: number },
  line: { p1: Point; p2: Point },
) => {
  const cx = circle.x
  const cy = circle.y
  const r = circle.r

  const x1 = line.p1.x
  const y1 = line.p1.y
  const x2 = line.p2.x
  const y2 = line.p2.y

  if (r < 0) return []

  const dx = x2 - x1
  const dy = y2 - y1
  const fx = x1 - cx
  const fy = y1 - cy
  const a = dx * dx + dy * dy

  if (a <= 1e-18) {
    return Math.abs(Math.hypot(fx, fy) - r) <= 1e-9 ? [{ x: x1, y: y1 }] : []
  }

  const b = 2 * (fx * dx + fy * dy)
  const c = fx * fx + fy * fy - r * r
  const discriminant = b * b - 4 * a * c
  const tangentEpsilon = 1e-12 * a
  const segmentEpsilon = 1e-9

  if (discriminant < -tangentEpsilon) return []

  if (Math.abs(discriminant) <= tangentEpsilon) {
    const t = -b / (2 * a)
    if (t >= -segmentEpsilon && t <= 1 + segmentEpsilon) {
      const clampedT = Math.max(0, Math.min(1, t))
      return [{ x: x1 + clampedT * dx, y: y1 + clampedT * dy }]
    }
    return []
  }

  const sqrtDiscriminant = Math.sqrt(discriminant)
  const roots = [
    (-b + sqrtDiscriminant) / (2 * a),
    (-b - sqrtDiscriminant) / (2 * a),
  ]
  const points: Point[] = []
  for (const t of roots) {
    if (t >= -segmentEpsilon && t <= 1 + segmentEpsilon) {
      const clampedT = Math.max(0, Math.min(1, t))
      points.push({ x: x1 + clampedT * dx, y: y1 + clampedT * dy })
    }
  }

  return points
}
