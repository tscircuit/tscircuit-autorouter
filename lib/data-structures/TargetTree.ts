interface Target {
  x: number
  y: number
  bounds: {
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
  connectionName: string
  availableZ: number[]
}

export type BucketCoordinate = `${number}x${number}`

export class TargetTree {
  buckets: Map<BucketCoordinate, [Target, number][]>
  CELL_SIZE = 5

  constructor(public targets: Target[]) {
    this.buckets = new Map()
    for (let i = 0; i < targets.length; i++) {
      const target = targets[i]
      const { minX, minY, maxX, maxY } = target.bounds
      if (
        !Number.isFinite(minX) ||
        !Number.isFinite(minY) ||
        !Number.isFinite(maxX) ||
        !Number.isFinite(maxY)
      ) {
        continue
      }
      const minBucketX = Math.floor(minX / this.CELL_SIZE)
      const maxBucketX = Math.floor(maxX / this.CELL_SIZE)
      const minBucketY = Math.floor(minY / this.CELL_SIZE)
      const maxBucketY = Math.floor(maxY / this.CELL_SIZE)
      for (let bucketX = minBucketX; bucketX <= maxBucketX; bucketX++) {
        for (let bucketY = minBucketY; bucketY <= maxBucketY; bucketY++) {
          const bucketKey = `${bucketX}x${bucketY}` as BucketCoordinate
          const bucket = this.buckets.get(bucketKey)
          if (!bucket) {
            this.buckets.set(bucketKey, [[target, i]])
          } else {
            bucket.push([target, i])
          }
        }
      }
    }
  }

  getBucketKey(x: number, y: number): BucketCoordinate {
    return `${Math.floor(x / this.CELL_SIZE)}x${Math.floor(y / this.CELL_SIZE)}`
  }

  getTargetsInArea(
    centerX: number,
    centerY: number,
    width: number,
    height: number,
  ): Target[] {
    const targets: Target[] = []
    const alreadyAddedTargets = new Set<number>()
    const minX = centerX - width / 2
    const minY = centerY - height / 2
    const maxX = centerX + width / 2
    const maxY = centerY + height / 2
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(maxY)
    ) {
      return targets
    }
    const minBucketX = Math.floor(minX / this.CELL_SIZE)
    const maxBucketX = Math.floor(maxX / this.CELL_SIZE)
    const minBucketY = Math.floor(minY / this.CELL_SIZE)
    const maxBucketY = Math.floor(maxY / this.CELL_SIZE)
    for (let bucketX = minBucketX; bucketX <= maxBucketX; bucketX++) {
      for (let bucketY = minBucketY; bucketY <= maxBucketY; bucketY++) {
        const bucketKey = `${bucketX}x${bucketY}` as BucketCoordinate
        const bucket = this.buckets.get(bucketKey) || []
        for (const targetWithIndex of bucket) {
          if (alreadyAddedTargets.has(targetWithIndex[1])) continue
          alreadyAddedTargets.add(targetWithIndex[1])
          targets.push(targetWithIndex[0])
        }
      }
    }
    return targets
  }
}
