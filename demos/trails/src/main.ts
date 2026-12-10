import {formatTrail} from "./format.ts";
import {type Trail, distance} from "./trail.ts";

const trails: Trail[] = [
  {
    name: "Mist Falls",
    segments: [
      {length: 2.4, climb: 120},
      {length: 1.8, climb: 310},
      {length: 0.6, climb: -40},
    ],
  },
  {
    name: "Ridge Loop",
    segments: [
      {length: 4.1, climb: 520},
      {length: 3.3, climb: 280},
      {length: 5.2, climb: -800},
    ],
  },
  {
    name: "Lakeshore",
    segments: [{length: 3.0, climb: 15}],
  },
];

// Shortest first.
for (const trail of trails.toSorted((a, b) => distance(a) - distance(b))) {
  console.log(formatTrail(trail));
}
