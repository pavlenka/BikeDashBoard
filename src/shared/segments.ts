/** Explicit recording boundaries survive preview sampling and never imply travel. */
export function splitSegments<T extends { segmentStart?: boolean }>(points: T[]): T[][] {
  const segments: T[][] = [];
  for (const point of points) {
    if (!segments.length || point.segmentStart) segments.push([]);
    segments[segments.length - 1].push(point);
  }
  return segments;
}

export function sampleSeconds(
  samples: Array<{ timestamp: string; segmentStart?: boolean; segmentEndAt?: string }>,
  index: number,
  cadence: number,
) {
  const sample = samples[index];
  const next = samples[index + 1];
  const raw = next && !next.segmentStart
    ? (Date.parse(next.timestamp) - Date.parse(sample.timestamp)) / 1_000 : cadence;
  const end = sample.segmentEndAt
    ? Math.max(0, (Date.parse(sample.segmentEndAt) - Date.parse(sample.timestamp)) / 1_000) : Infinity;
  return Math.min(Math.max(raw, 1), cadence * 2, end);
}
