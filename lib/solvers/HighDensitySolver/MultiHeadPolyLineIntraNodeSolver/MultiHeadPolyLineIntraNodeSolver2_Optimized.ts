import { PolyLine2, MHPoint2, Candidate2 } from "./types2"
import { MultiHeadPolyLineIntraNodeSolver } from "./MultiHeadPolyLineIntraNodeSolver"

type NetForce = { fx: number; fy: number }

type ForceSegment = {
  p1: MHPoint2
  p2: MHPoint2
  p1x: number
  p1y: number
  p2x: number
  p2y: number
  deltaX: number
  deltaY: number
  lengthSquared: number
  layer: number
  p1Idx: number
  p2Idx: number
  p1Force: NetForce | undefined
  p2Force: NetForce | undefined
  lastTargetLine: number
  lastEndpointIndex: number
  lastFx: number
  lastFy: number
  lastForceActive: boolean
}

type ForceVia = {
  point: MHPoint2
  layers: number[]
  index: number
  force: NetForce | undefined
}

type ForceGeometry = {
  segments: ForceSegment[]
  segmentsByLayer: ForceSegment[][]
  layerMask: number
  hasUnbucketedLayer: boolean
  vias: ForceVia[]
}

type ForceWorkspace = {
  netForces: NetForce[][]
  geometry: ForceGeometry[]
}

const FORCE_MAGNITUDE = 0.02
const VIA_FORCE_MULTIPLIER = 2.0
const INSIDE_VIA_FORCE_MULTIPLIER = 4.0
const SEGMENT_FORCE_MULTIPLIER = 1.0
const FORCE_DECAY_RATE = 6
const BOUNDARY_FORCE_STRENGTH = 0.008
const FORCE_EPSILON = 1e-6

function applySegmentEndpointForce(
  epX: number,
  epY: number,
  epIdx: number,
  otherSeg: ForceSegment,
  targetLine: number,
  targetForce: NetForce | undefined,
): void {
  let fx: number
  let fy: number
  // Adjacent segments share an endpoint. Geometry stays fixed until all
  // forces have been summed, and each segment belongs to one opposite line.
  if (
    otherSeg.lastTargetLine === targetLine &&
    otherSeg.lastEndpointIndex === epIdx
  ) {
    if (!otherSeg.lastForceActive) return
    fx = otherSeg.lastFx
    fy = otherSeg.lastFy
  } else {
    let closestX = otherSeg.p1x
    let closestY = otherSeg.p1y
    const lengthSquared = otherSeg.lengthSquared
    if (lengthSquared !== 0) {
      const deltaX = otherSeg.deltaX
      const deltaY = otherSeg.deltaY
      const projectionRatio = Math.max(
        0,
        Math.min(
          1,
          ((epX - closestX) * deltaX + (epY - closestY) * deltaY) /
            lengthSquared,
        ),
      )
      closestX += projectionRatio * deltaX
      closestY += projectionRatio * deltaY
    }
    const dx = epX - closestX
    const dy = epY - closestY
    const dSq = dx * dx + dy * dy
    otherSeg.lastTargetLine = targetLine
    otherSeg.lastEndpointIndex = epIdx
    if (dSq <= FORCE_EPSILON) {
      otherSeg.lastForceActive = false
      return
    }
    const dist = Math.sqrt(dSq)
    const mag =
      SEGMENT_FORCE_MULTIPLIER *
      FORCE_MAGNITUDE *
      Math.exp(-FORCE_DECAY_RATE * dist)
    fx = (dx / dist) * mag
    fy = (dy / dist) * mag
    otherSeg.lastFx = fx
    otherSeg.lastFy = fy
    otherSeg.lastForceActive = true
  }

  // push this endpoint
  if (targetForce) {
    targetForce.fx += fx
    targetForce.fy += fy
  }
  // equal & opposite distributed onto the two endpoints of the other seg
  const halfNegFx = -fx * 0.5
  const halfNegFy = -fy * 0.5
  const p1Force = otherSeg.p1Force
  if (p1Force) {
    p1Force.fx += halfNegFx
    p1Force.fy += halfNegFy
  }
  const p2Force = otherSeg.p2Force
  if (p2Force) {
    p2Force.fx += halfNegFx
    p2Force.fy += halfNegFy
  }
}

function applyViaSegmentForce(
  via: ForceVia,
  seg: ForceSegment,
  viaRadius: number,
): void {
  let closestX = seg.p1.x
  let closestY = seg.p1.y
  if (seg.lengthSquared !== 0) {
    const projectionRatio = Math.max(
      0,
      Math.min(
        1,
        ((via.point.x - seg.p1.x) * seg.deltaX +
          (via.point.y - seg.p1.y) * seg.deltaY) /
          seg.lengthSquared,
      ),
    )
    closestX += projectionRatio * seg.deltaX
    closestY += projectionRatio * seg.deltaY
  }
  const dx = via.point.x - closestX
  const dy = via.point.y - closestY
  const dSq = dx * dx + dy * dy
  if (!(dSq > FORCE_EPSILON)) return

  const dist = Math.sqrt(dSq)
  let forceMultiplier = VIA_FORCE_MULTIPLIER
  let effectiveDistance: number
  if (dist < viaRadius) {
    forceMultiplier *= INSIDE_VIA_FORCE_MULTIPLIER
    effectiveDistance = Math.max(FORCE_EPSILON, dist)
  } else {
    effectiveDistance = Math.max(FORCE_EPSILON, dist - viaRadius)
  }

  const forceMag =
    forceMultiplier *
    FORCE_MAGNITUDE *
    Math.exp(-FORCE_DECAY_RATE * effectiveDistance)
  const fx = (dx / dist) * forceMag
  const fy = (dy / dist) * forceMag

  if (via.force) {
    via.force.fx += fx
    via.force.fy += fy
  }
  if (seg.p1Force) {
    seg.p1Force.fx += -fx / 2
    seg.p1Force.fy += -fy / 2
  }
  if (seg.p2Force) {
    seg.p2Force.fx += -fx / 2
    seg.p2Force.fy += -fy / 2
  }
}

export class MultiHeadPolyLineIntraNodeSolver2 extends MultiHeadPolyLineIntraNodeSolver {
  private forceWorkspace: ForceWorkspace = { netForces: [], geometry: [] }

  private prepareForceWorkspace(polyLines: PolyLine2[]): ForceWorkspace {
    const { netForces, geometry } = this.forceWorkspace
    // Discard removed lines and points rather than retaining past candidates.
    netForces.length = polyLines.length
    geometry.length = polyLines.length
    for (let lineIndex = 0; lineIndex < polyLines.length; lineIndex++) {
      const polyLine = polyLines[lineIndex]!
      let forces = netForces[lineIndex]
      if (!forces) {
        forces = []
        netForces[lineIndex] = forces
      }
      forces.length = polyLine.mPoints.length
      for (let pointIndex = 0; pointIndex < forces.length; pointIndex++) {
        const force = forces[pointIndex]
        if (force) {
          force.fx = 0
          force.fy = 0
        } else {
          forces[pointIndex] = { fx: 0, fy: 0 }
        }
      }
      let lineGeometry = geometry[lineIndex]
      if (!lineGeometry) {
        lineGeometry = {
          segments: [],
          segmentsByLayer: [],
          layerMask: 0,
          hasUnbucketedLayer: false,
          vias: [],
        }
        geometry[lineIndex] = lineGeometry
      } else {
        lineGeometry.layerMask = 0
        lineGeometry.hasUnbucketedLayer = false
        for (
          let layerIdx = 0;
          layerIdx < lineGeometry.segmentsByLayer.length;
          layerIdx++
        ) {
          const bucket = lineGeometry.segmentsByLayer[layerIdx]
          if (bucket) bucket.length = 0
        }
      }
      const { segments, segmentsByLayer, vias } = lineGeometry
      const lastPointIndex = polyLine.mPoints.length + 1
      segments.length = lastPointIndex
      let viaCount = 0
      for (let pointIndex = 0; pointIndex <= lastPointIndex; pointIndex++) {
        const point =
          pointIndex === 0
            ? polyLine.start
            : pointIndex === lastPointIndex
              ? polyLine.end
              : polyLine.mPoints[pointIndex - 1]!
        if (pointIndex < lastPointIndex) {
          const nextPoint =
            pointIndex + 1 === lastPointIndex
              ? polyLine.end
              : polyLine.mPoints[pointIndex]!
          const deltaX = nextPoint.x - point.x
          const deltaY = nextPoint.y - point.y
          let segment = segments[pointIndex]
          if (!segment) {
            segment = {
              p1: point,
              p2: nextPoint,
              p1x: point.x,
              p1y: point.y,
              p2x: nextPoint.x,
              p2y: nextPoint.y,
              deltaX,
              deltaY,
              lengthSquared: deltaX * deltaX + deltaY * deltaY,
              layer: point.z2,
              p1Idx: pointIndex,
              p2Idx: pointIndex + 1,
              p1Force: forces[pointIndex - 1],
              p2Force: forces[pointIndex],
              lastTargetLine: -1,
              lastEndpointIndex: -1,
              lastFx: 0,
              lastFy: 0,
              lastForceActive: false,
            }
            segments[pointIndex] = segment
          } else {
            segment.p1 = point
            segment.p2 = nextPoint
            segment.p1x = point.x
            segment.p1y = point.y
            segment.p2x = nextPoint.x
            segment.p2y = nextPoint.y
            segment.deltaX = deltaX
            segment.deltaY = deltaY
            segment.lengthSquared = deltaX * deltaX + deltaY * deltaY
            segment.layer = point.z2
            segment.p1Idx = pointIndex
            segment.p2Idx = pointIndex + 1
            segment.p1Force = forces[pointIndex - 1]
            segment.p2Force = forces[pointIndex]
            segment.lastTargetLine = -1
            segment.lastEndpointIndex = -1
            segment.lastFx = 0
            segment.lastFy = 0
            segment.lastForceActive = false
          }
          const segLayer = point.z2
          if (Number.isInteger(segLayer) && segLayer >= 0 && segLayer < 31) {
            lineGeometry.layerMask |= 1 << segLayer
            let bucket = segmentsByLayer[segLayer]
            if (!bucket) {
              bucket = []
              segmentsByLayer[segLayer] = bucket
            }
            bucket.push(segment)
          } else {
            lineGeometry.hasUnbucketedLayer = true
          }
        }
        if (point.z1 !== point.z2) {
          let via = vias[viaCount]
          if (!via) {
            via = {
              point,
              layers: [point.z1, point.z2],
              index: pointIndex,
              force: forces[pointIndex - 1],
            }
            vias[viaCount] = via
          } else {
            via.point = point
            via.layers[0] = point.z1
            via.layers[1] = point.z2
            via.index = pointIndex
            via.force = forces[pointIndex - 1]
          }
          viaCount++
        }
      }
      vias.length = viaCount
    }
    return this.forceWorkspace
  }

  override getSolverName(): string {
    return "MultiHeadPolyLineIntraNodeSolver2"
  }

  computeG(polyLines: any, candidate: any) {
    return candidate.g + 0.000005 + candidate.viaCount * 0.000005 * 100
  }

  /**
   * We don't use the heuristic because we don't queue new candidates with this
   * solver
   */
  computeH(candidate: any) {
    const { minGaps } = candidate
    let collisionScore = 0
    for (const gap of minGaps) {
      if (gap < 0) {
        collisionScore += this.obstacleMargin
      }
      if (gap < this.obstacleMargin) {
        collisionScore += this.obstacleMargin - gap
      }
    }
    return collisionScore * 0.011 // 100 iterations @ hdpolyline09_optimized
  }

  _step() {
    if (this.phase === "setup") {
      this.setupInitialPolyLines()
      this.phase = "solving"
      return
    }

    const currentCandidate = this.candidates.shift()
    if (!currentCandidate) {
      this.tryFinalAcceptance()
      if (this.solved) return
      this.failed = true
      return
    }
    this.lastCandidate = currentCandidate

    if (this.checkIfSolved(currentCandidate)) {
      this.solved = true
      this._setSolvedRoutes()
      return
    }

    // Apply forces iteratively to the current candidate
    let lastStepMoved = false
    let magForceApplied = 0
    // First run we just do a single step to get the force applied for h
    // computation
    const stepsToRun = currentCandidate.magForceApplied === undefined ? 1 : 10
    for (let step = 0; step < stepsToRun; step++) {
      const result = this.applyForcesToPolyLines(currentCandidate.polyLines)
      magForceApplied += result.magForceApplied
      lastStepMoved = result.lastStepMoved
      if (!result.lastStepMoved) break
    }
    currentCandidate.magForceApplied = magForceApplied

    currentCandidate.minGaps = this.computeMinGapBtwPolyLines(
      currentCandidate.polyLines,
    )

    if (this.checkIfSolved(currentCandidate)) {
      this.solved = true
      this._setSolvedRoutes()
      return
    }

    currentCandidate.g = this.computeG(
      currentCandidate.polyLines,
      currentCandidate,
    )
    currentCandidate.h = this.computeH(currentCandidate)
    currentCandidate.f = currentCandidate.g + currentCandidate.h

    if (lastStepMoved) {
      this.insertCandidate(currentCandidate)
    }
  }

  /**
   * Applies repulsive forces between polylines (segments and vias) and boundary forces
   * directly modifying the input polyLines array.
   * Returns true if any mPoint was moved, false otherwise.
   */
  applyForcesToPolyLines(polyLines: PolyLine2[]): {
    lastStepMoved: boolean
    magForceApplied: number
  } {
    let magForceApplied = 0
    const numPolyLines = polyLines.length
    const EPSILON = FORCE_EPSILON
    const viaDiameter = this.viaDiameter
    const viaRadius = viaDiameter / 2

    // 1. Initialize net forces structure: netForces[lineIdx][mPointIdx] = {fx, fy}
    const { netForces, geometry } = this.prepareForceWorkspace(polyLines)

    // 2. Calculate forces between all pairs of polylines
    // Points move only after all forces have been accumulated.
    for (let i = 0; i < numPolyLines; i++) {
      const geom1 = geometry[i]!
      const { segments: segments1, vias: vias1 } = geom1
      for (let j = i + 1; j < numPolyLines; j++) {
        const geom2 = geometry[j]!
        const { segments: segments2, vias: vias2 } = geom2

        // --- Interaction Calculations ---

        // a) Segment <-> Segment
        if (geom1.hasUnbucketedLayer || geom2.hasUnbucketedLayer) {
          for (let s1Idx = 0; s1Idx < segments1.length; s1Idx++) {
            const seg1 = segments1[s1Idx]!
            for (let s2Idx = 0; s2Idx < segments2.length; s2Idx++) {
              const seg2 = segments2[s2Idx]!
              if (seg1.layer === seg2.layer) {
                applySegmentEndpointForce(
                  seg1.p1x,
                  seg1.p1y,
                  seg1.p1Idx,
                  seg2,
                  i,
                  seg1.p1Force,
                )
                applySegmentEndpointForce(
                  seg1.p2x,
                  seg1.p2y,
                  seg1.p2Idx,
                  seg2,
                  i,
                  seg1.p2Force,
                )
                applySegmentEndpointForce(
                  seg2.p1x,
                  seg2.p1y,
                  seg2.p1Idx,
                  seg1,
                  j,
                  seg2.p1Force,
                )
                applySegmentEndpointForce(
                  seg2.p2x,
                  seg2.p2y,
                  seg2.p2Idx,
                  seg1,
                  j,
                  seg2.p2Force,
                )
              }
            }
          }
        } else if ((geom1.layerMask & geom2.layerMask) !== 0) {
          const segments2ByLayer = geom2.segmentsByLayer
          for (let s1Idx = 0; s1Idx < segments1.length; s1Idx++) {
            const seg1 = segments1[s1Idx]!
            const matchingSegments2 = segments2ByLayer[seg1.layer]
            if (!matchingSegments2 || matchingSegments2.length === 0) continue
            for (let s2Idx = 0; s2Idx < matchingSegments2.length; s2Idx++) {
              const seg2 = matchingSegments2[s2Idx]!
              applySegmentEndpointForce(
                seg1.p1x,
                seg1.p1y,
                seg1.p1Idx,
                seg2,
                i,
                seg1.p1Force,
              )
              applySegmentEndpointForce(
                seg1.p2x,
                seg1.p2y,
                seg1.p2Idx,
                seg2,
                i,
                seg1.p2Force,
              )
              applySegmentEndpointForce(
                seg2.p1x,
                seg2.p1y,
                seg2.p1Idx,
                seg1,
                j,
                seg2.p1Force,
              )
              applySegmentEndpointForce(
                seg2.p2x,
                seg2.p2y,
                seg2.p2Idx,
                seg1,
                j,
                seg2.p2Force,
              )
            }
          }
        }

        // b) Via <-> Segment
        for (let v1Idx = 0; v1Idx < vias1.length; v1Idx++) {
          const via1 = vias1[v1Idx]!
          const z1 = via1.layers[0]!
          const z2 = via1.layers[1]!
          for (let s2Idx = 0; s2Idx < segments2.length; s2Idx++) {
            const seg2 = segments2[s2Idx]!
            if (seg2.layer === z1 || seg2.layer === z2) {
              applyViaSegmentForce(via1, seg2, viaRadius)
            }
          }
        }
        for (let v2Idx = 0; v2Idx < vias2.length; v2Idx++) {
          const via2 = vias2[v2Idx]!
          const z1 = via2.layers[0]!
          const z2 = via2.layers[1]!
          for (let s1Idx = 0; s1Idx < segments1.length; s1Idx++) {
            const seg1 = segments1[s1Idx]!
            if (seg1.layer === z1 || seg1.layer === z2) {
              applyViaSegmentForce(via2, seg1, viaRadius)
            }
          }
        }

        // c) Via <-> Via
        for (let v1Idx = 0; v1Idx < vias1.length; v1Idx++) {
          const via1 = vias1[v1Idx]!
          const v1z0 = via1.layers[0]!
          const v1z1 = via1.layers[1]!
          for (let v2Idx = 0; v2Idx < vias2.length; v2Idx++) {
            const via2 = vias2[v2Idx]!
            const v2z0 = via2.layers[0]!
            const v2z1 = via2.layers[1]!
            if (
              v1z0 === v2z0 ||
              v1z0 === v2z1 ||
              v1z1 === v2z0 ||
              v1z1 === v2z1
            ) {
              const dx = via1.point.x - via2.point.x
              const dy = via1.point.y - via2.point.y
              const dSq = dx * dx + dy * dy

              if (dSq > EPSILON) {
                const dist = Math.sqrt(dSq)
                let forceMultiplier = VIA_FORCE_MULTIPLIER
                let effectiveDistance = dist

                if (dist < viaDiameter) {
                  // Vias overlap
                  forceMultiplier *= INSIDE_VIA_FORCE_MULTIPLIER // Apply stronger force
                  // Use center-to-center distance directly for decay calculation
                  effectiveDistance = Math.max(EPSILON, dist)
                } else {
                  // Vias do not overlap
                  // Calculate distance between edges
                  effectiveDistance = Math.max(EPSILON, dist - viaDiameter)
                }

                // Exponential falloff
                const forceMag =
                  forceMultiplier *
                  FORCE_MAGNITUDE *
                  Math.exp(-FORCE_DECAY_RATE * effectiveDistance)
                const fx_j_on_i = (dx / dist) * forceMag // Force applied by via2 (j) onto via1 (i)
                const fy_j_on_i = (dy / dist) * forceMag

                // Apply force from via2 (j) onto via1 (i)
                if (via1.force) {
                  via1.force.fx += fx_j_on_i
                  via1.force.fy += fy_j_on_i
                }
                // Apply force from via1 (i) onto via2 (j)
                if (via2.force) {
                  via2.force.fx += -fx_j_on_i
                  via2.force.fy += -fy_j_on_i
                }
              }
            }
          }
        }
      }
    }

    // 2.5 Calculate forces between vias WITHIN the SAME polyline
    for (let i = 0; i < numPolyLines; i++) {
      const { vias } = geometry[i]!

      if (vias.length < 2) continue // Need at least two vias to interact

      for (let v1Idx = 0; v1Idx < vias.length; v1Idx++) {
        for (let v2Idx = v1Idx + 1; v2Idx < vias.length; v2Idx++) {
          const via1 = vias[v1Idx]
          const via2 = vias[v2Idx]

          // Vias on the same polyline always interact (repel) regardless of layer
          const dx = via1.point.x - via2.point.x
          const dy = via1.point.y - via2.point.y
          const dSq = dx * dx + dy * dy

          if (dSq > EPSILON) {
            const dist = Math.sqrt(dSq)
            let forceMultiplier = VIA_FORCE_MULTIPLIER
            let effectiveDistance = dist

            if (dist < this.viaDiameter) {
              // Vias overlap
              forceMultiplier *= INSIDE_VIA_FORCE_MULTIPLIER // Apply stronger force
              effectiveDistance = Math.max(EPSILON, dist)
            } else {
              // Vias do not overlap
              effectiveDistance = Math.max(EPSILON, dist - this.viaDiameter)
            }

            // Exponential falloff
            const forceMag =
              forceMultiplier *
              FORCE_MAGNITUDE *
              Math.exp(-FORCE_DECAY_RATE * effectiveDistance)
            const fx_2_on_1 = (dx / dist) * forceMag // Force applied by via2 onto via1
            const fy_2_on_1 = (dy / dist) * forceMag

            // Apply force from via2 onto via1 (both on line i)
            if (via1.force) {
              via1.force.fx += fx_2_on_1
              via1.force.fy += fy_2_on_1
            }
            // Apply force from via1 onto via2 (both on line i) - opposite direction
            if (via2.force) {
              via2.force.fx += -fx_2_on_1
              via2.force.fy += -fy_2_on_1
            }
          }
        }
      }
    }

    // 3. Apply forces directly to the input polyLines
    let pointsMoved = false
    for (let i = 0; i < numPolyLines; i++) {
      for (let k = 0; k < polyLines[i].mPoints.length; k++) {
        const mPoint = polyLines[i].mPoints[k]
        const netForce = netForces[i][k] // Get the pre-calculated net force

        // No need to sum contributions here anymore

        const isVia = mPoint.z1 !== mPoint.z2
        let currentForceX = netForce.fx // Start with the repulsive/attractive force
        let currentForceY = netForce.fy
        let newX = mPoint.x + currentForceX
        let newY = mPoint.y + currentForceY

        if (isVia) {
          // Apply exponential boundary force ONLY to vias
          const radius = this.viaDiameter / 2
          let boundaryForceX = 0
          let boundaryForceY = 0

          // Use a margin appropriate for vias pushing away from the edge
          const baseForceMargin = this.viaDiameter / 2
          const forceMargin = baseForceMargin + this.BOUNDARY_PADDING

          const minX = this.bounds.minX + forceMargin
          const maxX = this.bounds.maxX - forceMargin
          const minY = this.bounds.minY + forceMargin
          const maxY = this.bounds.maxY - forceMargin

          const distOutsideMinX = minX + radius - mPoint.x // How far the via *center* is past the allowed edge
          const distOutsideMaxX = mPoint.x - (maxX - radius)
          const distOutsideMinY = minY + radius - mPoint.y
          const distOutsideMaxY = mPoint.y - (maxY - radius)

          if (distOutsideMinX > 0) {
            boundaryForceX =
              BOUNDARY_FORCE_STRENGTH *
              (Math.exp(distOutsideMinX / (this.obstacleMargin * 2)) - 1)
          } else if (distOutsideMaxX > 0) {
            boundaryForceX =
              -BOUNDARY_FORCE_STRENGTH *
              (Math.exp(distOutsideMaxX / (this.obstacleMargin * 2)) - 1)
          }

          if (distOutsideMinY > 0) {
            boundaryForceY =
              BOUNDARY_FORCE_STRENGTH *
              (Math.exp(distOutsideMinY / (this.obstacleMargin * 2)) - 1)
          } else if (distOutsideMaxY > 0) {
            boundaryForceY =
              -BOUNDARY_FORCE_STRENGTH *
              (Math.exp(distOutsideMaxY / (this.obstacleMargin * 2)) - 1)
          }

          // Add boundary force to the current force being considered for this step
          currentForceX += boundaryForceX
          currentForceY += boundaryForceY
          newX = mPoint.x + currentForceX
          newY = mPoint.y + currentForceY

          // Optional: Clamp via position as a hard stop if force isn't enough?
          // newX = Math.max(this.bounds.minX + radius, Math.min(this.bounds.maxX - radius, newX));
          // newY = Math.max(this.bounds.minY + radius, Math.min(this.bounds.maxY - radius, newY));
        } else {
          // For regular points, CLAMP position to bounds + traceWidth/2 padding
          const basePadding = this.traceWidth / 2
          const padding = basePadding + this.BOUNDARY_PADDING
          newX = Math.max(
            this.bounds.minX + padding,
            Math.min(this.bounds.maxX - padding, newX),
          )
          newY = Math.max(
            this.bounds.minY + padding,
            Math.min(this.bounds.maxY - padding, newY),
          )
        }

        // Dampen force? Add friction? (Optional) - Applied before clamping/boundary force

        // Check if the *total applied force* (including boundary) is significant
        if (
          Math.abs(currentForceX) < EPSILON &&
          Math.abs(currentForceY) < EPSILON
        ) {
          continue // No significant force applied in this step, skip update
        }

        // Limit maximum movement per step? (Optional)
        // const maxMove = this.cellSize;
        const forceMag = Math.sqrt(
          currentForceX * currentForceX + currentForceY * currentForceY,
        )
        magForceApplied += forceMag
        // Update position if moved significantly from original position
        // Use the calculated (and potentially clamped/boundary-forced) newX, newY
        if (
          Math.abs(mPoint.x - newX) > EPSILON ||
          Math.abs(mPoint.y - newY) > EPSILON
        ) {
          mPoint.x = newX
          mPoint.y = newY
          pointsMoved = true
        }
      }
      // Recompute hash after potential modifications
    }

    // Return whether any points actually moved
    return { lastStepMoved: pointsMoved, magForceApplied }
  }
}
