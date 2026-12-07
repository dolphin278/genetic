// Packing the car for a camping trip.
//
// The everyday problem: you have 60 things you would like to bring and 400
// litres of boot and roof box. Each thing takes some space and has a score
// for how much you would miss it (1 to 100). Which things go in, so the total
// score is as high as possible and everything still fits?
//
// Why not try every packing? Each thing is either in or out, so there are
// 2 x 2 x ... (60 times) = 1,152,921,504,606,846,976 packings. A computer
// checking a billion a second would need 36 years.
//
// What you will see: the count, a progress line every 50 rounds while the
// search runs (it keeps 200 candidate packings, keeps the better ones, mixes
// two good packings into a new one and makes small random tweaks), the
// packing it found as a bar list, a check against the best possible score,
// and problems of the same shape. (With other seeds the search sometimes
// stops a point or two short of the best; the check line says how close.)
//
// Pictures: `node examples/stories/packing.ts --html packing.html` writes a
// page with the packed boot, every item and the score climbing round by
// round; `--svg packing.svg` writes the item chart alone. Both work offline.
import * as BitString from "genetic/BitString";
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Stop from "genetic/Stop";
import * as Visual from "../visual/svg.ts";
import * as F from "../visual/fingerprint.ts";

interface Thing {
  readonly name: string;
  readonly litres: number;
  readonly miss: number; // how much you would miss it, 1 to 100
}

const SPACE = 400;
const THINGS: readonly Thing[] = [
  { name: "tent", litres: 35, miss: 100 },
  { name: "sleeping bags", litres: 40, miss: 90 },
  { name: "sleeping mats", litres: 24, miss: 70 },
  { name: "pillows", litres: 16, miss: 30 },
  { name: "camping stove", litres: 8, miss: 70 },
  { name: "gas canisters", litres: 4, miss: 60 },
  { name: "pots and pans", litres: 10, miss: 45 },
  { name: "cool box", litres: 50, miss: 65 },
  { name: "water can", litres: 20, miss: 75 },
  { name: "first-aid kit", litres: 3, miss: 100 },
  { name: "torches", litres: 2, miss: 60 },
  { name: "rain jackets", litres: 10, miss: 85 },
  { name: "warm fleeces", litres: 16, miss: 70 },
  { name: "hiking boots", litres: 14, miss: 80 },
  { name: "swimwear", litres: 3, miss: 35 },
  { name: "beach towels", litres: 12, miss: 40 },
  { name: "sun cream", litres: 1, miss: 55 },
  { name: "bug spray", litres: 1, miss: 50 },
  { name: "camping chairs", litres: 30, miss: 40 },
  { name: "folding table", litres: 25, miss: 25 },
  { name: "picnic blanket", litres: 6, miss: 30 },
  { name: "board games", litres: 6, miss: 20 },
  { name: "guitar", litres: 35, miss: 45 },
  { name: "inflatable kayak", litres: 40, miss: 55 },
  { name: "kayak paddles", litres: 12, miss: 20 },
  { name: "snorkel sets", litres: 6, miss: 30 },
  { name: "fishing rods", litres: 10, miss: 25 },
  { name: "football", litres: 5, miss: 15 },
  { name: "kite", litres: 4, miss: 15 },
  { name: "frisbee", litres: 1, miss: 10 },
  { name: "books", litres: 5, miss: 25 },
  { name: "tablet and chargers", litres: 2, miss: 50 },
  { name: "power bank", litres: 1, miss: 45 },
  { name: "camera", litres: 3, miss: 40 },
  { name: "binoculars", litres: 2, miss: 25 },
  { name: "hammock", litres: 4, miss: 35 },
  { name: "washing-up kit", litres: 3, miss: 30 },
  { name: "rubbish bags", litres: 1, miss: 20 },
  { name: "toolbox", litres: 12, miss: 35 },
  { name: "tyre repair kit", litres: 8, miss: 65 },
  { name: "road atlas", litres: 1, miss: 10 },
  { name: "snack box", litres: 15, miss: 60 },
  { name: "breakfast cereal", litres: 8, miss: 30 },
  { name: "coffee maker", litres: 6, miss: 45 },
  { name: "wine", litres: 9, miss: 25 },
  { name: "dog bed", litres: 30, miss: 50 },
  { name: "dog food", litres: 12, miss: 70 },
  { name: "bike helmets", litres: 10, miss: 30 },
  { name: "lantern", litres: 5, miss: 40 },
  { name: "axe", litres: 3, miss: 20 },
  { name: "barbecue grill", litres: 20, miss: 35 },
  { name: "charcoal", litres: 15, miss: 25 },
  { name: "marshmallows", litres: 2, miss: 20 },
  { name: "umbrella", litres: 3, miss: 25 },
  { name: "wellies", litres: 12, miss: 35 },
  { name: "bag of spare clothes", litres: 35, miss: 75 },
  { name: "laundry bag", litres: 5, miss: 10 },
  { name: "yoga mat", litres: 5, miss: 15 },
  { name: "travel cot", litres: 25, miss: 60 },
  { name: "baby bath", litres: 20, miss: 20 },
];
const COUNT = THINGS.length;

function litresOf(packing: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < COUNT; i++) if (packing[i] === 1) total += THINGS[i]!.litres;
  return total;
}

function scoreOf(packing: Uint8Array): number {
  let total = 0;
  for (let i = 0; i < COUNT; i++) if (packing[i] === 1) total += THINGS[i]!.miss;
  return total;
}

/**
 * The best possible score, by a shortcut that only works for this exact
 * puzzle shape (one size limit, whole litres). Used only to check the answer.
 */
function bestPossible(): number {
  const best = new Int32Array(SPACE + 1);
  for (const t of THINGS)
    for (let c = SPACE; c >= t.litres; c--) {
      const withIt = best[c - t.litres]! + t.miss;
      if (withIt > best[c]!) best[c] = withIt;
    }
  return best[SPACE]!;
}

console.log("PACKING THE CAR FOR A CAMPING TRIP");
console.log(
  String(COUNT) + " things you would like to bring, " + String(SPACE) + " litres of space.",
);
console.log("Each thing has a size and a score for how much you would miss it (1 to 100).");
console.log("Goal: the highest total score that still fits.");
console.log("");
console.log("Each thing is either in or out: 2 x 2 x ... (" + String(COUNT) + " times).");
for (const line of Visual.hopeless(Visual.power(2n, COUNT), "packings")) console.log(line);
console.log("");
console.log("The search keeps 200 candidate packings. Each round it scores them, keeps the");
console.log("better ones, mixes two good packings into a new one and makes small random");
console.log("tweaks. A packing that does not fit ranks below every packing that does.");
console.log('In the progress lines below, "best" is the score of the best packing so far.');
console.log("");

const ga = GA.makeExn({
  representation: BitString.makeExn({ length: COUNT }), // 1 = it goes in the car
  fitness: scoreOf,
  violation: (packing) => Math.max(0, litresOf(packing) - SPACE), // litres too many
  sense: "maximize",
  populationSize: 200,
  seed: 1n,
});

// Progress lines go to stdout without clock figures, so this transcript is
// the same on every run. In your own code, `Progress.reporter()` with no
// options prints live lines with speed and time left to stderr.
const progress = Progress.reporter({
  format: "text",
  write: (line) => {
    process.stdout.write(line);
  },
  every: 50,
  timing: false,
});
const climb: Visual.Point[] = [];
let firstFit = -1;
// F hashes the whole run to the last bit, for this repository's golden tests.
const fp = F.make();
const out = GA.run(ga, [Stop.stagnation(150), Stop.generations(1_000)], {
  onStart: progress.onStart,
  onStep: (step) => {
    progress.onStep(step);
    F.addStep(fp, ga, step);
    if (step.bestEver.violation === 0) {
      if (firstFit < 0) firstFit = step.generation;
      climb.push({ x: step.generation, y: step.bestEver.fitness });
    }
  },
  onEnd: progress.onEnd,
});
F.addBits(fp, GA.population(ga));

const packing = out.best.genome;
const optimum = bestPossible();
const packed: number[] = [];
const left: number[] = [];
for (let i = 0; i < COUNT; i++) {
  if (packing[i] === 1) packed.push(i);
  else left.push(i);
}
// Highest score first; ties keep list order (sort is stable).
const byScore = (a: number, b: number): number => THINGS[b]!.miss - THINGS[a]!.miss;
packed.sort(byScore);
left.sort(byScore);

console.log("");
if (firstFit > 0) console.log("First packing that fits: round " + String(firstFit) + ".");
console.log(
  "Best packing found: score " +
    String(out.best.fitness) +
    ", " +
    String(litresOf(packing)) +
    " of " +
    String(SPACE) +
    " litres, " +
    String(packed.length) +
    " things, after scoring " +
    Visual.groupDigits(BigInt(out.evaluations)) +
    " packings.",
);
console.log(Visual.lookedAt(Visual.power(2n, COUNT), out.evaluations));
console.log(
  "Check: a shortcut that works only for this exact puzzle proves the best possible score is " +
    String(optimum) +
    (out.best.fitness === optimum
      ? ". The search found it."
      : "; the search reached " + Visual.oneDecimal((out.best.fitness / optimum) * 100) + "%."),
);
console.log("");
console.log("In the car (litres, then score):");
let widest = 0;
for (const t of THINGS) if (t.litres > widest) widest = t.litres;
for (const i of packed) {
  const t = THINGS[i]!;
  console.log(
    "  " +
      Visual.padEnd(t.name, 21) +
      Visual.padStart(String(t.litres), 3) +
      " L " +
      Visual.bar(t.litres, widest, 10) +
      Visual.padStart(String(t.miss), 5),
  );
}
const leftNames: string[] = [];
for (const i of left) leftNames.push(THINGS[i]!.name);
console.log("Left at home: " + leftNames.join(", ") + ".");
console.log("");
console.log("You could use this for any 'pick the best set within a limit' problem:");
console.log("- which projects to fund from a fixed budget");
console.log("- which features fit in the next release, given the team's days");
console.log("- which parcels to load into a truck with a weight limit");
console.log("- which ads to run in a fixed amount of airtime");
console.log("- which servers or jobs to keep within a power or memory cap");

// ---------------------------------------------------------------------------
// Pictures (only with --html or --svg)
// ---------------------------------------------------------------------------

function itemChart(): { readonly width: number; readonly height: number; readonly body: string } {
  const width = 360;
  // Every label is sized to read at 12 px or more on a phone.
  const font = String(Visual.legibleFontSize(width));
  const row = 18;
  const labelW = 136;
  const barW = 150;
  const order = packed.concat(left);
  const top = 40;
  const height = top + order.length * row + 8;
  let s =
    '<text class="t" font-size="' +
    font +
    '" x="0" y="14">Size in litres; score on the right</text>\n' +
    '<rect class="s1" x="0" y="25" width="10" height="7" rx="1"/>' +
    '<text class="t2" font-size="' +
    font +
    '" x="14" y="33">packed</text>' +
    '<rect class="muted" x="72" y="25" width="10" height="7" rx="1"/>' +
    '<text class="t2" font-size="' +
    font +
    '" x="86" y="33">left at home</text>\n';
  for (let r = 0; r < order.length; r++) {
    const i = order[r]!;
    const t = THINGS[i]!;
    const y = top + r * row;
    const inCar = packing[i] === 1;
    const w = Math.max(2, (t.litres / widest) * barW);
    s +=
      "<g><title>" +
      Visual.esc(
        t.name +
          ": " +
          String(t.litres) +
          " L, score " +
          String(t.miss) +
          (inCar ? ", packed" : ", left at home"),
      ) +
      "</title>" +
      '<rect class="hit" x="0" y="' +
      String(y) +
      '" width="' +
      String(width) +
      '" height="' +
      String(row) +
      '"/>' +
      '<text class="' +
      (inCar ? "t" : "t2") +
      '" font-size="' +
      font +
      '" x="' +
      String(labelW - 6) +
      '" y="' +
      String(y + 13) +
      '" text-anchor="end">' +
      Visual.esc(t.name) +
      "</text>" +
      '<rect class="' +
      (inCar ? "s1" : "muted") +
      '" x="' +
      String(labelW) +
      '" y="' +
      String(y + 3) +
      '" width="' +
      Visual.n1(w) +
      '" height="12" rx="2"/>' +
      '<text class="t2" font-size="' +
      font +
      '" x="' +
      Visual.n1(labelW + w + 6) +
      '" y="' +
      String(y + 13) +
      '">' +
      String(t.litres) +
      " L</text>" +
      '<text class="' +
      (inCar ? "t" : "t2") +
      '" font-size="' +
      font +
      '" x="' +
      String(width - 4) +
      '" y="' +
      String(y + 13) +
      '" text-anchor="end">' +
      String(t.miss) +
      "</text></g>\n";
  }
  return { width, height, body: s };
}

function bootBar(): string {
  const width = 400;
  const height = 44;
  const scale = width / SPACE;
  let x = 0;
  let s = "";
  for (const i of packed) {
    const t = THINGS[i]!;
    const w = t.litres * scale;
    s +=
      '<rect class="s1" x="' +
      Visual.n1(x) +
      '" y="0" width="' +
      Visual.n1(Math.max(0.5, w - 1)) +
      '" height="28"><title>' +
      Visual.esc(t.name + ": " + String(t.litres) + " L") +
      "</title></rect>\n";
    x += w;
  }
  if (x < width - 0.5)
    s +=
      '<rect class="muted" x="' +
      Visual.n1(x) +
      '" y="0" width="' +
      Visual.n1(width - x) +
      '" height="28"><title>empty space</title></rect>\n';
  s +=
    '<text class="t2" font-size="13" x="0" y="42">0 L</text>' +
    '<text class="t2" font-size="13" x="' +
    String(width) +
    '" y="42" text-anchor="end">' +
    String(SPACE) +
    " L</text>\n";
  return Visual.svgInline(
    width,
    height,
    "Boot space: " + String(litresOf(packing)) + " of " + String(SPACE) + " litres used",
    s,
  );
}

const chart = itemChart();
const climbSvg = Visual.svgInline(
  400,
  240,
  "Best score so far, by round",
  Visual.stepChart(climb, {
    width: 400,
    height: 240,
    xLabel: "round",
    yLabel: "best score so far",
    tip: (p) => "round " + String(p.x) + ": score " + String(p.y),
  }),
);
let rows = "";
for (const i of packed.concat(left)) {
  const t = THINGS[i]!;
  rows +=
    "<tr><td>" +
    Visual.esc(t.name) +
    '</td><td class="num">' +
    String(t.litres) +
    '</td><td class="num">' +
    String(t.miss) +
    "</td><td>" +
    (packing[i] === 1 ? "packed" : "left at home") +
    "</td></tr>\n";
}
const html = Visual.htmlPage(
  "Packing the car: what the search chose",
  "<h1>Packing the car for a camping trip</h1>\n" +
    "<p>" +
    String(COUNT) +
    " things, " +
    String(SPACE) +
    " litres of space. There are " +
    Visual.esc(Visual.groupDigits(Visual.power(2n, COUNT))) +
    " ways to choose, far too many to try. The search scored " +
    Visual.esc(Visual.groupDigits(BigInt(out.evaluations))) +
    " packings and found a score of " +
    String(out.best.fitness) +
    " (best possible: " +
    String(optimum) +
    ").</p>\n" +
    "<h2>The boot</h2>\n<figure>" +
    bootBar() +
    "<figcaption>" +
    String(litresOf(packing)) +
    " of " +
    String(SPACE) +
    " litres used by " +
    String(packed.length) +
    " things. Hover a block to see what it is, or open the table of all things below.</figcaption></figure>\n" +
    "<h2>What went in, what stayed home</h2>\n<figure>" +
    Visual.svgInline(chart.width, chart.height, "Every thing, packed or left at home", chart.body) +
    "</figure>\n" +
    "<h2>How the search got there</h2>\n<figure>" +
    climbSvg +
    "<figcaption>Best score so far after each round (from round " +
    String(firstFit) +
    ", the first round with a packing that fits). Flat stretches are rounds without a better packing.</figcaption></figure>\n" +
    '<details><summary>All things in a table</summary><div class="scroll"><table>' +
    '<tr><th>thing</th><th class="num">litres</th><th class="num">score</th><th>chosen</th></tr>\n' +
    rows +
    "</table></div></details>\n" +
    '<p class="note">Made by examples/stories/packing.ts with the genetic library. Seed 1.</p>\n',
);
await Visual.savePictures(html, Visual.svgFile(chart.width, chart.height, chart.body));
console.log(F.line(fp));
