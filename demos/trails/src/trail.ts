/** One stretch of a trail, between two waypoints. */
export interface Segment {
  /** How far it runs, in kilometres. */
  length: number;
  /** How much it climbs, in metres. Downhill is negative. */
  climb: number;
}

/** A named trail, walked from its first segment to its last. */
export interface Trail {
  name: string;
  segments: Segment[];
}

export type Difficulty = "easy" | "moderate" | "hard";

/** The whole length of a trail, in kilometres. */
export function distance(trail: Trail): number {
  return trail.segments.reduce((sum, segment) => sum + segment.length, 0);
}

/** How far a trail climbs in all, counting only the uphill stretches. */
export function elevationGain(trail: Trail): number {
  return trail.segments
    .filter((segment) => segment.climb > 0)
    .reduce((sum, segment) => sum + segment.climb, 0);
}

/**
 * How hard a trail is, by Naismith's rule: an hour for every five
 * kilometres, and another for every 600 metres of climbing.
 */
export function difficulty(trail: Trail): Difficulty {
  const hours = distance(trail) / 5 + elevationGain(trail) / 600;
  if (hours < 2) {
    return "easy";
  }
  return hours < 5 ? "moderate" : "hard";
}
