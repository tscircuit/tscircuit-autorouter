/** How densely sites are sampled along one side of a node. */
export type SampleSpacing = {
  /** Sites are sampled about this far apart (mm). */
  spacingMm: number
  maxSamplesPerSide: number
}

/** Spacing for sampling where immutable copper leaves a node usable. */
export const COPPER_SAMPLE_SPACING: SampleSpacing = {
  spacingMm: 0.1,
  maxSamplesPerSide: 25,
}

/**
 * Number of samples along one side of a node, `length` mm long. An odd
 * count puts one sample on the centre line, where a lone site sits.
 */
export function getOddSampleCount(
  length: number,
  { spacingMm, maxSamplesPerSide }: SampleSpacing,
): number {
  const count = Math.min(
    maxSamplesPerSide,
    Math.max(1, Math.round(length / spacingMm)),
  )
  if (count % 2 === 1) return count
  return count + 1
}
