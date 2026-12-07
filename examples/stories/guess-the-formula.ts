// Read your weight before the bathroom scale stops wobbling.
//
// The everyday problem: you step on an old spring scale and the needle swings
// past your weight, back, and past it again, slowly settling. You only have
// the first 3 seconds of readings (20 a second, a bit noisy, and three of them
// junk because your foot slipped). Where will the needle stop?
//
// Physics says a swinging needle follows one formula with five unknown
// numbers:
//
//   reading(t) = weight + swing * fade(t * calm) * wave(t * speed + start)
//
// (fade is e^-x and wave is the cosine; you don't need either to follow along.)
// Find the five numbers that match the readings and `weight` is the answer,
// seconds before the needle gets there.
//
// Why not try every combination? Weight from 30 to 150 kg to 0.1 kg, swing to
// 0.1 kg, calm and speed to 0.01, start to 0.01: about 10^14 combinations,
// each compared with 60 readings. Comparing a billion readings a second would
// take about 69 days. And there is no ready-made formula for these five numbers:
// they sit inside e^ and cos, where the school recipe for fitting a straight
// line does not apply.
//
// What genetic needs is only a way to score a guess: draw the curve and add up
// how far it misses each reading. It starts with 100 random curves, keeps the
// closer ones, mixes two good curves into a new one, tweaks a number slightly,
// and repeats. The score here adds plain distances rather than squared ones,
// so the three junk readings cannot drag the curve towards them. Picking the
// scoring rule is your call, which is the point.
//
// What you will see: the readings and the best curve as a text chart, then
// the predicted weight next to two naive guesses. A live progress report goes
// to stderr.
//
// `--html scale.html` writes a page with the chart and the score over the
// rounds; `--svg scale.svg` writes the chart alone. Both work offline and are
// written on every runtime, including a scriptc native build.
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Random from "genetic/Random";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as V from "../visual/svg.ts";
import * as F from "../visual/fingerprint.ts";

// e^-x and cos from + - * / only: Math.exp and Math.cos may differ in the last
// bit between runtimes, and one differing bit would change the whole search.

const TWO_PI = 2 * Math.PI;

/** e^-x for x >= 0: a Taylor series of e^(x/16), squared four times, inverted. */
function fade(x: number): number {
  const y = x / 16;
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 14; k++) {
    term = (term * y) / k;
    sum += term;
  }
  sum *= sum;
  sum *= sum;
  sum *= sum;
  sum *= sum;
  return 1 / sum;
}

/** cos x: brought into [-pi, pi], a Taylor series of cos(x/2), then cos x = 2cos^2(x/2) - 1. */
function wave(x: number): number {
  const r = x - TWO_PI * Math.round(x / TWO_PI);
  const h2 = (r / 2) * (r / 2);
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 8; k++) {
    term = (-term * h2) / ((2 * k - 1) * (2 * k));
    sum += term;
  }
  return 2 * sum * sum - 1;
}

// ------------------------------------------------------------- the readings

/** The five unknowns, in the order each candidate curve stores its five numbers. */
const NAMES: readonly string[] = ["weight", "swing", "calm", "speed", "start"];
const LOWER: readonly number[] = [30, 0, 0, 0.5, 0];
const UPPER: readonly number[] = [150, 30, 3, 15, TWO_PI];

/** The needle's position at t seconds for the five numbers p. */
function needle(p: Float64Array | readonly number[], t: number): number {
  return p[0]! + p[1]! * fade(t * p[2]!) * wave(t * p[3]! + p[4]!);
}

/** The scale nobody can see inside: what the program uses to make up the readings. */
const TRUTH: readonly number[] = [72.4, 11, 0.55, 4.4, 0.4];
const RATE = 20; // readings per second
const SECONDS = 3;
const JUNK: readonly number[] = [17, 18, 41]; // readings spoiled by a slipping foot

/** 60 readings: the true needle plus seeded noise (0.6 kg typical), three of them junk. */
function makeReadings(): Float64Array {
  const rng = Random.make(2024n);
  const r = new Float64Array(RATE * SECONDS);
  for (let i = 0; i < r.length; i++) {
    r[i] = needle(TRUTH, i / RATE) + 0.6 * Random.gaussian(rng);
  }
  for (const i of JUNK) r[i] = r[i]! - 25 - 10 * Random.float(rng);
  return r;
}

const readings = makeReadings();

// ------------------------------------------------------------- the score

/** How far a curve misses the readings: the sum of plain distances, in kg. Lower is better. */
function miss(p: Float64Array): number {
  let sum = 0;
  for (let i = 0; i < readings.length; i++) sum += Math.abs(needle(p, i / RATE) - readings[i]!);
  return sum;
}

// ------------------------------------------------------------- the search

const ga = GA.makeExn({
  representation: RealVector.makeExn({ lower: LOWER, upper: UPPER }),
  fitness: miss,
  sense: "minimize",
  populationSize: 100,
  seed: 5n,
});

// ------------------------------------------------------------- the report

const fmt = (x: number): string => V.oneDecimal(x);
const two = (x: number): string => String(Math.round(x * 100) / 100);

console.log("Guessing where a wobbling scale will settle from 3 seconds of readings.");
console.log("");
// The grid of the header: 0.1 kg steps for weight and swing, 0.01 for the rest.
let combos = 1n;
for (let i = 0; i < NAMES.length; i++) {
  const step = i < 2 ? 0.1 : 0.01;
  combos *= BigInt(Math.round((UPPER[i]! - LOWER[i]!) / step) + 1);
}
// Rounded to the nearest day (bigint division alone would round down).
const perDay = 1_000_000_000n * 86_400n;
const days = (combos * BigInt(RATE * SECONDS) + perDay / 2n) / perDay;
console.log(
  "Possible curves on a fine grid: " +
    V.groupDigits(combos) +
    " (a " +
    String(combos.toString().length) +
    "-digit number).",
);
console.log(
  "Comparing a billion readings a second, trying them all takes about " +
    V.groupDigits(days) +
    " days.",
);
console.log("");
console.log(
  "The search scores each curve by the total kg it misses over all " +
    String(readings.length) +
    " readings.",
);
console.log('In the progress lines on stderr, "best" is that total for the best curve so far:');
console.log(
  "lower is better, and dividing by " +
    String(readings.length) +
    " gives the average miss per reading.",
);
console.log("");

// The search runs here, after the introduction, so the progress lines on stderr
// follow the lines that explain them.
const report = Progress.reporter();
/** Average miss per reading of the best curve after each round, for the chart. */
const history: number[] = [];
// F hashes the whole run to the last bit, for this repository's golden tests.
const fp = F.make();
const out = GA.run(ga, [Stop.generations(300)], {
  ...report,
  onStep: (step) => {
    report.onStep(step);
    F.addStep(fp, ga, step);
    history.push(step.bestEver.fitness / readings.length);
  },
});
F.addReals(fp, GA.population(ga));
const best = out.best.genome;

/** A text chart of 0..PLOT_S seconds: readings as o, the best curve as *, its weight as -. */
const PLOT_S = 6;
const COLS = 60;
const ROWS = 16;
const yLow = 58; // 2 kg per row; the junk readings sit on the bottom row
const yHigh = 88;
/** The chart row of a value in kg, 0 at the top; out-of-range values sit on the edge rows. */
function row(v: number): number {
  return Math.round(((yHigh - Math.max(yLow, Math.min(yHigh, v))) / (yHigh - yLow)) * (ROWS - 1));
}
function textChart(): void {
  const grid: string[][] = [];
  for (let r = 0; r < ROWS; r++) grid.push(Array.from({ length: COLS }, () => " "));
  const wRow = row(best[0]!);
  for (let c = 0; c < COLS; c++) grid[wRow]![c] = "-";
  for (let i = 0; i < readings.length; i++) {
    grid[row(readings[i]!)]![Math.floor(((i / RATE) * COLS) / PLOT_S)] = "o";
  }
  for (let c = 0; c < COLS; c++) grid[row(needle(best, ((c + 0.5) * PLOT_S) / COLS))]![c] = "*";
  for (let r = 0; r < ROWS; r++) {
    const kg = yHigh - (r * (yHigh - yLow)) / (ROWS - 1);
    const label = r % 2 === 0 ? V.padStart(String(Math.round(kg)), 3) + " kg |" : "       |";
    console.log(label + grid[r]!.join(""));
  }
  console.log("       +" + "-".repeat(COLS));
  let axis = "        ";
  for (let s = 0; s <= PLOT_S; s++)
    axis += V.padEnd(String(s) + " s", s < PLOT_S ? COLS / PLOT_S : 3);
  console.log(axis);
}
textChart();
console.log("        o reading (60 in 3 s; the 3 junk ones sit on the bottom row)");
console.log("        * best curve, - where it settles");
console.log("");

let sum = 0;
for (let i = 0; i < readings.length; i++) sum += readings[i]!;
console.log("Your weight:");
console.log("  average of all readings      " + fmt(sum / readings.length) + " kg");
console.log("  last reading                 " + fmt(readings[readings.length - 1]!) + " kg");
console.log("  where the best curve settles " + fmt(best[0]!) + " kg");
console.log("  (the made-up truth           " + fmt(TRUTH[0]!) + " kg)");
console.log("");
console.log("The five numbers genetic found, next to the truth the readings were made from:");
for (let i = 0; i < NAMES.length; i++) {
  console.log(
    "  " +
      V.padEnd(NAMES[i]!, 7) +
      V.padStart(two(best[i]!), 6) +
      "   (truth " +
      two(TRUTH[i]!) +
      ")",
  );
}
console.log(
  "Average miss per reading, junk included: " +
    two(out.best.fitness / readings.length) +
    " kg, after " +
    V.groupDigits(BigInt(out.evaluations)) +
    " curves were scored.",
);
console.log("");
console.log("You could use the same recipe whenever you can score a guess but not solve for it:");
console.log("- predict when a cooling drink, a charging battery or a rising dough levels off");
console.log("- fit a growth curve to early sales or sign-ups to see where they top out");
console.log("- find the settings of a model of a heater or a motor from a short test run");
console.log("- calibrate a sensor from a few noisy measurements, glitches included");

// ------------------------------------------- optional picture files (flags)

const W = 400; // fonts are 13 units: about 11 px on a 375 px phone
const H = 300;
const LEFT = 52;
const RIGHT = 16;
const TOP = 12;
const BOTTOM = 40;
const pw = W - LEFT - RIGHT;
const ph = H - TOP - BOTTOM;
const yMin = 20;
const yMax = 100;
const sx = (t: number): number => LEFT + (t / PLOT_S) * pw;
const sy = (v: number): number =>
  TOP + ph - ((Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin)) * ph;

// Axis and note labels; the picture is W wide and must read on a phone.
const FONT = String(V.legibleFontSize(W));

/** Readings as dots, the best curve as a line (dashed past the last reading), its weight as a line. */
function fitChart(): string {
  let s = "";
  for (let v = yMin; v <= yMax; v += 20) {
    s +=
      '<line class="grid" x1="' +
      String(LEFT) +
      '" x2="' +
      String(LEFT + pw) +
      '" y1="' +
      V.n1(sy(v)) +
      '" y2="' +
      V.n1(sy(v)) +
      '"/>' +
      '<text class="t2" font-size="' +
      FONT +
      '" text-anchor="end" x="' +
      String(LEFT - 6) +
      '" y="' +
      V.n1(sy(v)) +
      '" dy="4">' +
      String(v) +
      "</text>\n";
  }
  for (let t = 0; t <= PLOT_S; t++) {
    s +=
      '<text class="t2" font-size="' +
      FONT +
      '" text-anchor="middle" x="' +
      V.n1(sx(t)) +
      '" y="' +
      String(TOP + ph + 18) +
      '">' +
      String(t) +
      "</text>\n";
  }
  s +=
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="middle" x="' +
    V.n1(LEFT + pw / 2) +
    '" y="' +
    String(H - 4) +
    '">seconds</text>\n' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="middle" transform="translate(14 ' +
    V.n1(TOP + ph / 2) +
    ') rotate(-90)">kg</text>\n';
  // Where the curve settles.
  const wy = V.n1(sy(best[0]!));
  s +=
    '<line x1="' +
    String(LEFT) +
    '" x2="' +
    String(LEFT + pw) +
    '" y1="' +
    wy +
    '" y2="' +
    wy +
    '" style="stroke:var(--s2);stroke-width:1.5;stroke-dasharray:6 4"/>' +
    '<text class="t" font-size="' +
    FONT +
    '" text-anchor="end" x="' +
    String(LEFT + pw) +
    '" y="' +
    wy +
    '" dy="-6">settles at ' +
    fmt(best[0]!) +
    " kg</text>\n";
  // The curve: solid over the readings, dashed for the forecast.
  let seen = "";
  let ahead = "";
  for (let i = 0; i <= 240; i++) {
    const t = (i * PLOT_S) / 240;
    const pt = V.n1(sx(t)) + " " + V.n1(sy(needle(best, t)));
    if (t <= SECONDS) seen += (seen === "" ? "M" : "L") + pt;
    if (t >= SECONDS) ahead += (ahead === "" ? "M" : "L") + pt;
  }
  s += '<path class="line" d="' + seen + '"/>\n';
  s += '<path class="line" style="stroke-dasharray:4 4" d="' + ahead + '"/>\n';
  for (let i = 0; i < readings.length; i++) {
    const junk = JUNK.includes(i);
    s +=
      '<circle class="' +
      (junk ? "spot" : "t") +
      '" r="3" cx="' +
      V.n1(sx(i / RATE)) +
      '" cy="' +
      V.n1(sy(readings[i]!)) +
      '"><title>' +
      fmt(i / RATE) +
      " s: " +
      fmt(readings[i]!) +
      " kg" +
      (junk ? " (junk)" : "") +
      "</title></circle>";
  }
  s += "\n";
  return s;
}

const fit = fitChart();
const svg = V.svgFile(W, H, fit);

const points: V.Point[] = [];
for (let g = 0; g < history.length; g++) {
  if (g === 0 || g === history.length - 1 || history[g] !== history[g - 1]) {
    points.push({ x: g, y: Math.round(history[g]! * 100) / 100 });
  }
}
const scoreChart = V.stepChart(points, {
  width: 400,
  height: 240,
  xLabel: "round",
  yLabel: "kg missed per reading",
  tip: (p) => "round " + String(p.x) + ": " + String(p.y) + " kg",
});

let table =
  '<div class="scroll"><table><tr><th>number</th><th class="num">found</th>' +
  '<th class="num">truth</th></tr>';
for (let i = 0; i < NAMES.length; i++) {
  table +=
    "<tr><td>" +
    NAMES[i]! +
    '</td><td class="num">' +
    two(best[i]!) +
    '</td><td class="num">' +
    two(TRUTH[i]!) +
    "</td></tr>";
}
table += "</table></div>\n";

const html = V.htmlPage(
  "Where will the scale settle?",
  "<h1>Where will the scale settle?</h1>\n" +
    "<p>Three seconds of readings from a wobbling bathroom scale, three of them junk. " +
    "genetic searched for the five numbers of a swinging-needle formula that miss the " +
    "readings least, and the formula then says where the needle will stop: <strong>" +
    fmt(best[0]!) +
    " kg</strong>. The readings were made up from " +
    fmt(TRUTH[0]!) +
    " kg plus noise.</p>\n" +
    "<figure>" +
    V.svgInline(W, H, "readings and the best curve", fit) +
    "<figcaption>Dots are readings (grey: junk). The blue curve is the best guess; dashed " +
    "where it forecasts past the last reading. The dashed orange line is where it settles." +
    "</figcaption></figure>\n" +
    "<h2>The numbers it found</h2>\n" +
    table +
    "<h2>How the guesses improved</h2>\n" +
    "<figure>" +
    V.svgInline(400, 240, "average miss per reading against the round", scoreChart) +
    "<figcaption>Average miss per reading of the best curve so far. It cannot reach zero: " +
    "the readings are noisy, and the junk ones are always missed.</figcaption></figure>\n" +
    "<h2>You could use this for</h2>\n<ul>" +
    "<li>predicting when a cooling drink, a charging battery or a rising dough levels off</li>" +
    "<li>fitting a growth curve to early sales or sign-ups to see where they top out</li>" +
    "<li>finding the settings of a model of a heater or a motor from a short test run</li>" +
    "<li>calibrating a sensor from a few noisy measurements, glitches included</li></ul>\n" +
    '<p class="note">Made by examples/stories/guess-the-formula.ts with seed ' +
    String(out.seed) +
    ".</p>\n",
);
await V.savePictures(html, svg);
console.log(F.line(fp));
