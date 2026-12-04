// Planning a delivery round through a small town.
//
// The everyday problem: a van leaves the depot in the (made-up) town of
// Fernhill, stops once at each of 39 addresses (the bakery, the school, the
// vet...) and comes back. In which order should it visit them so the drive
// is as short as possible?
//
// Why not try every order? The first stop can be any of 39 places, the next
// any of the 38 left, and so on: 39 x 38 x ... x 1, halved because a route
// driven backwards has the same length. That is a 47-digit number of
// routes; a computer checking a billion a second would need about 23 billion
// billion times the age of the universe.
//
// What you will see: the count, a progress line every 100 rounds (the search
// keeps 200 candidate routes, keeps the shorter ones, mixes two good routes
// into a new one and makes small random tweaks such as driving one stretch
// in reverse), then a text map of the first round's best route and of the
// final route (about 120 km cut to about 43 km), with the stops in order.
// Problems of the same shape close it.
//
// Pictures: `node examples/stories/delivery.ts --html delivery.html` writes a
// page with the route at four moments of the search and the distance
// shrinking round by round; `--svg delivery.svg` writes the four maps alone.
// Both work offline.
import * as GA from "genetic/GA";
import * as Permutation from "genetic/Permutation";
import * as Problems from "genetic/Problems";
import * as Progress from "genetic/Progress";
import * as Random from "genetic/Random";
import * as Stop from "genetic/Stop";
import * as Visual from "../visual/svg.ts";
import * as F from "../visual/fingerprint.ts";

const NAMES: readonly string[] = [
  "Depot",
  "Bakery",
  "Library",
  "Primary school",
  "Town hall",
  "Vet",
  "Fire station",
  "Post office",
  "Florist",
  "Bike shop",
  "Dentist",
  "Swimming pool",
  "Cinema",
  "Hardware store",
  "Pharmacy",
  "Farm shop",
  "Garden centre",
  "Bookshop",
  "Cafe",
  "Butcher",
  "Health centre",
  "Train station",
  "Harbour office",
  "Museum",
  "Toy shop",
  "Hotel",
  "Laundrette",
  "Music school",
  "Sports club",
  "Pizzeria",
  "Bank",
  "Barber",
  "Market hall",
  "Art studio",
  "Nursery",
  "Gym",
  "Pet shop",
  "Garage",
  "Church hall",
  "Sailing club",
];
const N = NAMES.length; // 40 places: the depot and 39 stops
const WIDTH = 100; // the town is 10 km wide...
const HEIGHT = 60; // ...and 6 km tall; one unit is 100 m

// Where each place is: seeded, so the town is the same on every run.
const xs = new Float64Array(N);
const ys = new Float64Array(N);
{
  const rng = Random.make(1890n);
  for (let i = 0; i < N; i++) {
    for (;;) {
      const x = 2 + Random.int(rng, WIDTH - 3);
      const y = 2 + Random.int(rng, HEIGHT - 3);
      let free = true;
      for (let j = 0; j < i; j++) {
        const dx = xs[j]! - x;
        const dy = ys[j]! - y;
        if (dx * dx + dy * dy < 36) free = false; // keep places 600 m apart
      }
      if (free) {
        xs[i] = x;
        ys[i] = y;
        break;
      }
    }
  }
}
const dist = new Float64Array(N * N);
for (let i = 0; i < N; i++)
  for (let j = 0; j < N; j++) {
    const dx = xs[i]! - xs[j]!;
    const dy = ys[i]! - ys[j]!;
    dist[i * N + j] = Math.round(Math.sqrt(dx * dx + dy * dy) * 100); // whole metres
  }

const km = (metres: number): string => Visual.oneDecimal(metres / 1000) + " km";

/** The route as it is driven: starting and ending at the depot. */
function fromDepot(route: Int32Array): Int32Array {
  let start = 0;
  while (route[start] !== 0) start++;
  const out = new Int32Array(N);
  for (let i = 0; i < N; i++) out[i] = route[(start + i) % N]!;
  return out;
}

console.log("PLANNING A DELIVERY ROUND IN FERNHILL");
console.log(
  "One van, one depot, " + String(N - 1) + " addresses in a town 10 km wide and 6 km tall.",
);
console.log("Goal: visit every address once and return, with the shortest possible drive.");
console.log("");
console.log(
  "The first stop can be any of " +
    String(N - 1) +
    " places, the next any of " +
    String(N - 2) +
    " left, and so on;",
);
console.log("halve that, since a route driven backwards has the same length.");
for (const line of Visual.hopeless(Visual.factorial(N - 1) / 2n, "routes")) console.log(line);
console.log("");
console.log("The search keeps 200 candidate routes. Each round it measures them, keeps the");
console.log("shorter ones, mixes two good routes into a new one and makes small random");
console.log("tweaks, like driving one stretch of a route in reverse.");
console.log('In the progress lines below, "best" is the shortest route so far, in metres.');
console.log("");

const ga = GA.makeExn({
  // A route is an ordering of the 40 places.
  representation: Permutation.makeExn({
    size: N,
    crossover: { kind: "ox" },
    mutation: { kind: "inversion" }, // reverse one stretch of the route
  }),
  fitness: (route) => Problems.tourLength(route, dist),
  sense: "minimize",
  populationSize: 200,
  // Parents compete with their children for a place in the next round.
  replacement: "plus",
  seed: 40n,
});

// Progress lines go to stdout without clock figures, so this transcript is
// the same on every run. In your own code, `Progress.reporter()` with no
// options prints live lines with speed and time left to stderr.
const progress = Progress.reporter({
  format: "text",
  write: (line) => {
    process.stdout.write(line);
  },
  every: 100,
  timing: false,
});
const SNAP_ROUNDS: readonly number[] = [0, 50, 200];
const snapshots: { readonly round: number; readonly route: Int32Array; readonly length: number }[] =
  [];
const shrink: Visual.Point[] = [];
// F hashes the whole run to the last bit, for this repository's golden tests.
const fp = F.make();
const out = GA.run(ga, [Stop.stagnation(300), Stop.generations(3_000)], {
  onStart: progress.onStart,
  onStep: (step) => {
    progress.onStep(step);
    F.addStep(fp, ga, step);
    shrink.push({ x: step.generation, y: Math.round(step.bestEver.fitness / 100) / 10 });
    if (SNAP_ROUNDS.includes(step.generation))
      snapshots.push({
        round: step.generation,
        route: fromDepot(step.bestEver.genome),
        length: step.bestEver.fitness,
      });
  },
  onEnd: progress.onEnd,
});
F.addInts(fp, GA.population(ga));
const final = fromDepot(out.best.genome);
snapshots.push({ round: out.generation, route: final, length: out.best.fitness });

console.log("");
console.log(
  "Shortest route found: " +
    km(out.best.fitness) +
    " (the best of the first round was " +
    km(snapshots[0]!.length) +
    "), after measuring " +
    Visual.groupDigits(BigInt(out.evaluations)) +
    " routes.",
);
console.log(Visual.lookedAt(Visual.factorial(N - 1) / 2n, out.evaluations));
console.log("");

// ---------------------------------------------------------------------------
// Text map: D is the depot, letters are the stops in visiting order, dots the road.
// ---------------------------------------------------------------------------

const COLS = 51; // x / 2
const ROWS = 21; // y / 3
const LETTERS = "abcdefghijklmnopqrstuvwxyzABCEFGHIJKLMN"; // no D: that is the depot

const col = (x: number): number => Math.round((x / WIDTH) * (COLS - 1));
const row = (y: number): number => Math.round((y / HEIGHT) * (ROWS - 1));

function textMap(route: Int32Array): readonly string[] {
  const cells: string[] = [];
  for (let i = 0; i < COLS * ROWS; i++) cells.push(" ");
  for (let i = 0; i < N; i++) {
    const a = route[i]!;
    const b = route[(i + 1) % N]!;
    const c0 = col(xs[a]!);
    const r0 = row(ys[a]!);
    const c1 = col(xs[b]!);
    const r1 = row(ys[b]!);
    const steps = Math.max(Math.abs(c1 - c0), Math.abs(r1 - r0));
    for (let k = 1; k < steps; k++) {
      const c = Math.round(c0 + ((c1 - c0) * k) / steps);
      const r = Math.round(r0 + ((r1 - r0) * k) / steps);
      cells[r * COLS + c] = ".";
    }
  }
  for (let i = 0; i < N; i++) {
    const p = route[i]!;
    cells[row(ys[p]!) * COLS + col(xs[p]!)] = i === 0 ? "D" : LETTERS.charAt(i - 1);
  }
  const lines: string[] = ["+" + "-".repeat(COLS) + "+"];
  for (let r = 0; r < ROWS; r++)
    lines.push("|" + cells.slice(r * COLS, (r + 1) * COLS).join("") + "|");
  lines.push("+" + "-".repeat(COLS) + "+");
  return lines;
}

console.log("Best route of round 0 (" + km(snapshots[0]!.length) + "), stops lettered in order:");
for (const line of textMap(snapshots[0]!.route)) console.log(line);
console.log("");
console.log("Final route (" + km(out.best.fitness) + "):");
for (const line of textMap(final)) console.log(line);
let order = "D Depot";
for (let i = 1; i < N; i++) order += ", " + LETTERS.charAt(i - 1) + " " + NAMES[final[i]!]!;
console.log("Stops in order: " + order + ", back to D.");
console.log("");
console.log("You could use this for any 'best order to visit things' problem:");
console.log("- a technician's or nurse's daily round of home visits");
console.log("- the order a warehouse picker walks the shelves");
console.log("- the path of a drill or laser cutter over a sheet");
console.log("- a school-bus or rubbish-truck route");
console.log("- a sightseeing day that fits the most into the fewest kilometres");

// ---------------------------------------------------------------------------
// Pictures (only with --html or --svg)
// ---------------------------------------------------------------------------

// Map units to picture units: a page map is 400 x 240; the four maps of the
// SVG file share a 400-wide picture, so its text stays readable on a phone.
const PAGE_SCALE = 4;
const FILE_SCALE = 1.9;

function mapBody(
  route: Int32Array,
  dx: number,
  dy: number,
  scale: number,
  withTips: boolean,
): string {
  let path = "";
  for (let i = 0; i <= N; i++) {
    const p = route[i % N]!;
    path +=
      (i === 0 ? "M" : "L") + Visual.n1(dx + xs[p]! * scale) + " " + Visual.n1(dy + ys[p]! * scale);
  }
  let s =
    '<rect class="soft" x="' +
    String(dx) +
    '" y="' +
    String(dy) +
    '" width="' +
    Visual.n1(WIDTH * scale) +
    '" height="' +
    Visual.n1(HEIGHT * scale) +
    '" rx="6" opacity="0.35"/>\n<path class="line" d="' +
    path +
    '"/>\n';
  for (let i = 0; i < N; i++) {
    const p = route[i]!;
    const cx = Visual.n1(dx + xs[p]! * scale);
    const cy = Visual.n1(dy + ys[p]! * scale);
    const tip = i === 0 ? "Depot (start and finish)" : "stop " + String(i) + ": " + NAMES[p]!;
    s +=
      "<g>" +
      (withTips
        ? '<circle class="hit" r="9" cx="' +
          cx +
          '" cy="' +
          cy +
          '"><title>' +
          Visual.esc(tip) +
          "</title></circle>"
        : "") +
      '<circle class="' +
      (i === 0 ? "dot2" : "spot") +
      '" r="' +
      (i === 0 ? Visual.n1(1.5 * scale) : Visual.n1(0.875 * scale)) +
      '" cx="' +
      cx +
      '" cy="' +
      cy +
      '" pointer-events="none"/></g>\n';
  }
  return s;
}

function caption(snap: { readonly round: number; readonly length: number }, last: boolean): string {
  return (last ? "Final, round " : "Round ") + String(snap.round) + ": " + km(snap.length);
}

// The four maps in one SVG file, two by two, 400 wide.
const MAP_W = WIDTH * FILE_SCALE;
const MAP_H = HEIGHT * FILE_SCALE;
let grid = "";
for (let k = 0; k < snapshots.length; k++) {
  const snap = snapshots[k]!;
  const dx = 5 + (k % 2) * (MAP_W + 10);
  const dy = 24 + Math.floor(k / 2) * (MAP_H + 30);
  grid +=
    '<text class="t" font-size="14" x="' +
    String(dx) +
    '" y="' +
    String(dy - 7) +
    '">' +
    Visual.esc(caption(snap, k === snapshots.length - 1)) +
    "</text>\n" +
    mapBody(snap.route, dx, dy, FILE_SCALE, false);
}
const svg = Visual.svgFile(400, 24 + 2 * (MAP_H + 30) - 24, grid);

let figures = "";
for (let k = 0; k < snapshots.length; k++) {
  const snap = snapshots[k]!;
  figures +=
    "<figure>" +
    Visual.svgInline(
      WIDTH * PAGE_SCALE + 12,
      HEIGHT * PAGE_SCALE + 12,
      "Route map, " + caption(snap, k === snapshots.length - 1),
      mapBody(snap.route, 6, 6, PAGE_SCALE, true),
    ) +
    "<figcaption>" +
    Visual.esc(caption(snap, k === snapshots.length - 1)) +
    "</figcaption></figure>\n";
}
let stops = "";
for (let i = 0; i < N; i++)
  stops +=
    '<tr><td class="num">' +
    (i === 0 ? "start" : String(i)) +
    "</td><td>" +
    Visual.esc(NAMES[final[i]!]!) +
    "</td></tr>\n";
const html = Visual.htmlPage(
  "Fernhill delivery round: the route the search found",
  "<h1>A delivery round through Fernhill</h1>\n" +
    "<p>One van leaves the depot (orange dot), stops at " +
    String(N - 1) +
    " addresses and comes back. There are " +
    Visual.esc(Visual.groupDigits(Visual.factorial(N - 1) / 2n)) +
    " possible routes. The search measured " +
    Visual.esc(Visual.groupDigits(BigInt(out.evaluations))) +
    " of them and cut the drive from " +
    km(snapshots[0]!.length) +
    " to " +
    km(out.best.fitness) +
    ".</p>\n" +
    "<h2>The best route at four moments of the search</h2>\n" +
    '<p class="note">Hover a dot to see the place and its stop number. On a phone, open the stop-by-stop list at the end of the page.</p>\n' +
    '<div class="cols">\n' +
    figures +
    "</div>\n" +
    "<h2>How the drive got shorter</h2>\n<figure>" +
    Visual.svgInline(
      400,
      240,
      "Shortest route so far, in km, by round",
      Visual.stepChart(shrink, {
        width: 400,
        height: 240,
        xLabel: "round",
        yLabel: "shortest route so far (km)",
        tip: (p) => "round " + String(p.x) + ": " + String(p.y) + " km",
      }),
    ) +
    "<figcaption>Shortest route so far after each round. Flat stretches are rounds without a shorter route.</figcaption></figure>\n" +
    '<details><summary>Final route, stop by stop</summary><div class="scroll"><table>' +
    '<tr><th class="num">stop</th><th>place</th></tr>\n' +
    stops +
    "</table></div></details>\n" +
    '<p class="note">Made by examples/stories/delivery.ts with the genetic library. Seed 40.</p>\n',
);
await Visual.savePictures(html, svg);
console.log(F.line(fp));
