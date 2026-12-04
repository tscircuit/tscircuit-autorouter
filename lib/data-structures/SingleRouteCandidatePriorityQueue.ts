export type Node = {
  x: number
  y: number
  z: number

  g: number
  h: number
  f: number

  parent: Node | null
}

export class SingleRouteCandidatePriorityQueue<T extends Node = Node> {
  private heap: T[] = []
  // Search-node priorities are fixed while queued. Keep them contiguous so
  // sifts do not chase node objects and their retained parent paths.
  private costs: number[] = []

  constructor(nodes: T[]) {
    this.heap = []

    for (const node of nodes) {
      this.enqueue(node)
    }
  }

  // Removing an element will remove the
  // top element with highest priority then
  // heapifyDown will be called
  dequeue(): T | null {
    const heap = this.heap
    const length = heap.length
    if (length === 0) {
      return null
    }
    const costs = this.costs
    const item = heap[0]!
    const lastIndex = length - 1
    const lastItem = heap.pop()!
    const lastCost = costs.pop()!
    if (lastIndex > 0) {
      let index = 0
      while (true) {
        const leftChildIndex = (index << 1) + 1
        if (leftChildIndex >= lastIndex) break
        const rightChildIndex = leftChildIndex + 1
        let smallerChildIndex = leftChildIndex
        let smallerChildCost = costs[leftChildIndex]!
        if (rightChildIndex < lastIndex) {
          const rightChildCost = costs[rightChildIndex]!
          if (rightChildCost < smallerChildCost) {
            smallerChildIndex = rightChildIndex
            smallerChildCost = rightChildCost
          }
        }
        if (lastCost < smallerChildCost) {
          break
        }
        heap[index] = heap[smallerChildIndex]!
        costs[index] = smallerChildCost
        index = smallerChildIndex
      }
      heap[index] = lastItem
      costs[index] = lastCost
    }
    return item
  }

  peek(): T | null {
    if (this.heap.length === 0) {
      return null
    }
    return this.heap[0]
  }

  enqueue(item: T): void {
    const heap = this.heap
    const costs = this.costs
    const itemCost = item.f
    heap.push(item)
    costs.push(itemCost)
    let index = heap.length - 1
    while (index > 0) {
      const parentIndex = (index - 1) >> 1
      const parentCost = costs[parentIndex]!
      if (parentCost <= itemCost) break
      costs[index] = parentCost
      heap[index] = heap[parentIndex]!
      index = parentIndex
    }
    heap[index] = item
    costs[index] = itemCost
  }

  heapifyUp(): void {
    const heap = this.heap
    const costs = this.costs
    let index = heap.length - 1
    const item = heap[index]!
    const itemCost = item.f
    while (index > 0) {
      const parentIndex = (index - 1) >> 1
      const parentCost = costs[parentIndex]!
      if (parentCost <= itemCost) break
      costs[index] = parentCost
      heap[index] = heap[parentIndex]!
      index = parentIndex
    }
    heap[index] = item
    costs[index] = itemCost
  }

  heapifyDown(): void {
    const heap = this.heap
    const costs = this.costs
    let index = 0
    const heapLength = heap.length
    const item = heap[index]
    if (!item) return
    const itemCost = item.f
    while (true) {
      const leftChildIndex = (index << 1) + 1
      if (leftChildIndex >= heapLength) break
      const rightChildIndex = leftChildIndex + 1
      let smallerChildIndex = leftChildIndex
      let smallerChildCost = costs[leftChildIndex]!
      if (rightChildIndex < heapLength) {
        const rightChildCost = costs[rightChildIndex]!
        if (rightChildCost < smallerChildCost) {
          smallerChildIndex = rightChildIndex
          smallerChildCost = rightChildCost
        }
      }
      if (itemCost < smallerChildCost) {
        break
      }
      heap[index] = heap[smallerChildIndex]!
      costs[index] = smallerChildCost
      index = smallerChildIndex
    }
    heap[index] = item
    costs[index] = itemCost
  }

  /**
   * Returns the top N candidates sorted by f value (lowest first)
   */
  getTopN(n: number): T[] {
    return [...this.heap].sort((a, b) => a.f - b.f).slice(0, n)
  }
}
