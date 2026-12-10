import {type Trail, difficulty, distance, elevationGain} from "./trail.ts";

/** A distance as people say it: metres under a kilometre, else kilometres. */
export function formatDistance(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

/** One line about a trail, for a list of them. */
export function formatTrail(trail: Trail): string {
  const length = formatDistance(distance(trail));
  const climb = `${elevationGain(trail)} m up`;
  return `${trail.name.padEnd(18)} ${length.padStart(8)}  ${climb.padStart(9)}  ${difficulty(trail)}`;
}
