// A* can enqueue the same state more than once. Keep the cost at insertion
// so stale entries can be discarded without searching the heap.
export class Frontier {
  size = 0
  cells = new Int32Array(4096)
  costs = new Float32Array(4096)
  scores = new Float32Array(4096)

  private grow(): void {
    const capacity = this.cells.length * 2
    const cells = new Int32Array(capacity)
    const costs = new Float32Array(capacity)
    const scores = new Float32Array(capacity)
    cells.set(this.cells)
    costs.set(this.costs)
    scores.set(this.scores)
    this.cells = cells
    this.costs = costs
    this.scores = scores
  }

  push({
    cell,
    cost,
    score,
  }: { cell: number; cost: number; score: number }): void {
    if (this.size === this.cells.length) this.grow()
    const { cells, costs, scores } = this
    let i = this.size++
    while (i > 0) {
      const parent = (i - 1) >>> 1
      if (scores[parent] <= score) break
      cells[i] = cells[parent]
      costs[i] = costs[parent]
      scores[i] = scores[parent]
      i = parent
    }
    cells[i] = cell
    costs[i] = cost
    scores[i] = score
  }

  removeFirst(): void {
    const size = --this.size
    if (size === 0) return
    const { cells, costs, scores } = this
    const score = scores[size]
    let i = 0
    while (2 * i + 1 < size) {
      let child = 2 * i + 1
      if (child + 1 < size && scores[child + 1] <= scores[child]) child++
      cells[i] = cells[child]
      costs[i] = costs[child]
      scores[i] = scores[child]
      i = child
    }
    while (i > 0) {
      const parent = (i - 1) >>> 1
      if (scores[parent] <= score) break
      cells[i] = cells[parent]
      costs[i] = costs[parent]
      scores[i] = scores[parent]
      i = parent
    }
    cells[i] = cells[size]
    costs[i] = costs[size]
    scores[i] = score
  }
}
