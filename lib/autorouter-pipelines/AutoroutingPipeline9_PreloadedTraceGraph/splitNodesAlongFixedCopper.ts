import type { CapacityMeshNode } from "lib/types"

/** Grid samples over one node: true where it stays usable next to copper. */
type CopperSamples = {
  columns: number
  rows: number
  /** Indexed `column * rows + row`, from the node's minimum X and Y. */
  isClearOfCopper: boolean[]
}

type SampleRange = {
  minColumn: number
  /** Exclusive. */
  maxColumn: number
  minRow: number
  /** Exclusive. */
  maxRow: number
}

type SampleCut = { pieces: SampleRange[]; impurity: number }

type CutLimits = { minColumns: number; minRows: number }

/** A range of a node's samples and the smallest piece a cut may leave. */
type CutSearch = {
  samples: CopperSamples
  range: SampleRange
  limits: CutLimits
}

/**
 * Immutable copper can cover one part of a node and leave the rest usable.
 * The pathing graph sees a node as one uniform area, so cut such nodes along
 * the copper: each piece is then either open or covered.
 *
 * `sampleNode` says what usable means for a node and returns undefined to
 * leave it whole. Pieces are never narrower than `minPieceSize` mm.
 * Coordinates are board-world mm (+X right, +Y up).
 */
export function splitNodesAlongFixedCopper({
  nodes,
  sampleNode,
  minPieceSize,
}: {
  nodes: CapacityMeshNode[]
  sampleNode: (node: CapacityMeshNode) => CopperSamples | undefined
  minPieceSize: number
}): CapacityMeshNode[] {
  return nodes.flatMap((node): CapacityMeshNode[] => {
    const samples = sampleNode(node)
    if (!samples) return [node]
    const pieces = getUniformPieces({
      samples,
      range: {
        minColumn: 0,
        maxColumn: samples.columns,
        minRow: 0,
        maxRow: samples.rows,
      },
      limits: {
        minColumns: Math.ceil(minPieceSize / (node.width / samples.columns)),
        minRows: Math.ceil(minPieceSize / (node.height / samples.rows)),
      },
    })
    if (pieces.length === 1) return [node]
    const minX = node.center.x - node.width / 2
    const minY = node.center.y - node.height / 2
    const columnWidth = node.width / samples.columns
    const rowHeight = node.height / samples.rows
    const pieceNodes = pieces.map(
      (piece, pieceIndex): CapacityMeshNode => ({
        ...node,
        capacityMeshNodeId: `${node.capacityMeshNodeId}__piece_${pieceIndex}`,
        center: {
          x: minX + (columnWidth * (piece.minColumn + piece.maxColumn)) / 2,
          y: minY + (rowHeight * (piece.minRow + piece.maxRow)) / 2,
        },
        width: columnWidth * (piece.maxColumn - piece.minColumn),
        height: rowHeight * (piece.maxRow - piece.minRow),
        availableZ: [...node.availableZ],
      }),
    )
    // A smaller piece is sampled more finely and may show further bands.
    return splitNodesAlongFixedCopper({
      nodes: pieceNodes,
      sampleNode,
      minPieceSize,
    })
  })
}

/** A cut must make the pieces more uniform by at least this many samples. */
const MIN_IMPURITY_GAIN = 0.5

/**
 * Gini impurity scaled by the sample count: zero when the range is all open
 * or all covered, and lower for any cut whose sides differ in make-up.
 */
function getImpurity(samples: CopperSamples, range: SampleRange): number {
  let clearCount = 0
  for (let column = range.minColumn; column < range.maxColumn; column++) {
    for (let row = range.minRow; row < range.maxRow; row++) {
      if (samples.isClearOfCopper[column * samples.rows + row]) clearCount++
    }
  }
  const sampleCount =
    (range.maxColumn - range.minColumn) * (range.maxRow - range.minRow)
  return (clearCount * (sampleCount - clearCount)) / sampleCount
}

/** The straight cut that leaves the pieces most uniform. */
function getBestCut({
  samples,
  range,
  limits: { minColumns, minRows },
}: CutSearch): SampleCut | undefined {
  const candidateCuts: SampleRange[][] = []
  for (
    let column = range.minColumn + minColumns;
    column <= range.maxColumn - minColumns;
    column++
  ) {
    candidateCuts.push([
      { ...range, maxColumn: column },
      { ...range, minColumn: column },
    ])
  }
  for (let row = range.minRow + minRows; row <= range.maxRow - minRows; row++) {
    candidateCuts.push([
      { ...range, maxRow: row },
      { ...range, minRow: row },
    ])
  }
  let bestCut: SampleCut | undefined
  for (const pieces of candidateCuts) {
    let impurity = 0
    for (const piece of pieces) impurity += getImpurity(samples, piece)
    if (!bestCut || impurity < bestCut.impurity) bestCut = { pieces, impurity }
  }
  return bestCut
}

/** Cut recursively while a cut makes the pieces more uniform. */
function getUniformPieces({
  samples,
  range,
  limits,
}: CutSearch): SampleRange[] {
  const impurity = getImpurity(samples, range)
  if (impurity === 0) return [range]
  const cut = getBestCut({ samples, range, limits })
  if (!cut || impurity - cut.impurity < MIN_IMPURITY_GAIN) return [range]
  return cut.pieces.flatMap((piece) =>
    getUniformPieces({ samples, range: piece, limits }),
  )
}
