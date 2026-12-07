// Teach a tiny brain to balance a broom on a cart, by trial and score alone.
//
// The everyday problem: balance a broom upright on your palm. Here the palm
// is a cart on a 4.8 m track that can push left or right, and the broom is a
// 1 m pole on a hinge. A small "brain" looks at four numbers (where the cart
// is, how fast it moves, how far the pole leans, how fast it tips) and
// decides how hard to push. The brain is 25 dials: 4 helper neurons with 5
// dials each, and 5 more for the final push. Which dial settings keep the
// pole up?
//
// Why not try every setting? Even with each dial limited to 201 positions
// (-2.00 to 2.00 in steps of 0.02) that is 201^25, about 3.8 x 10^57
// settings, each needing a full simulation to score.
//
// Nobody writes down the right answer either: there is no table of "correct
// pushes" to learn from, only a score: how many seconds the pole stays up
// over four 20-second tests with a gust of wind halfway. Each second counts in
// full with the cart at the centre of the track, less the further the cart
// drifts, and nothing at the ends. That is enough for genetic.
// It starts with 50 random brains, keeps the ones that score higher, mixes
// two good brains into a new one, tweaks a dial or two at random, and
// repeats for 100 rounds. No formula for the physics or its slopes is needed.
//
// What you will see: the best brain's score after each round, then a
// text film of the cart and pole in the first test, for the best brain of
// round 0 and the final one. A live progress report goes to stderr.
//
// `--html pole.html` writes a page with charts of the pole's lean and the
// cart's position, both brains side by side; `--svg pole.svg` writes the
// chart alone. Both work offline and are written on every runtime, including
// a scriptc native build.
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as V from "../visual/svg.ts";
import * as F from "../visual/fingerprint.ts";

// ------------------------------------------------------------- the world

const GRAVITY = 9.8; // m/s^2
const CART_KG = 1.0;
const POLE_KG = 0.1;
const HALF_POLE_M = 0.5;
const MAX_PUSH_N = 10;
const TICK_S = 0.02; // the brain decides 50 times a second
const TRACK_M = 2.4; // the cart crashes beyond +-2.4 m
const FALL_RAD = 0.2094; // the pole counts as fallen beyond 12 degrees
const SECONDS = 20; // per test
const TICKS = SECONDS / TICK_S;

// sin and cos from + - * / only: Math.sin may differ in the last bit between
// runtimes, and one differing bit would change the whole search. Taylor
// series are exact enough here because the pole never leans past 0.25 rad.
function sin(x: number): number {
  const x2 = x * x;
  return x * (1 - (x2 / 6) * (1 - (x2 / 20) * (1 - (x2 / 42) * (1 - x2 / 72))));
}
function cos(x: number): number {
  const x2 = x * x;
  return 1 - (x2 / 2) * (1 - (x2 / 12) * (1 - (x2 / 30) * (1 - x2 / 56)));
}

/** Cart position (m), cart speed (m/s), pole lean (rad, + = right), pole tip speed (rad/s). */
interface State {
  x: number;
  v: number;
  angle: number;
  spin: number;
}

/** One tick of the classic cart-pole physics (Barto, Sutton and Anderson, 1983). */
function tick(s: State, push: number): void {
  const total = CART_KG + POLE_KG;
  const c = cos(s.angle);
  const sn = sin(s.angle);
  const temp = (push + POLE_KG * HALF_POLE_M * s.spin * s.spin * sn) / total;
  const angleAcc = (GRAVITY * sn - c * temp) / (HALF_POLE_M * (4 / 3 - (POLE_KG * c * c) / total));
  const xAcc = temp - (POLE_KG * HALF_POLE_M * angleAcc * c) / total;
  s.x += TICK_S * s.v;
  s.v += TICK_S * xAcc;
  s.angle += TICK_S * s.spin;
  s.spin += TICK_S * angleAcc;
}

function fallen(s: State): boolean {
  return s.x < -TRACK_M || s.x > TRACK_M || s.angle < -FALL_RAD || s.angle > FALL_RAD;
}

// ------------------------------------------------------------- the brain

const HIDDEN = 4;
const DIALS = HIDDEN * 5 + HIDDEN + 1; // 25

/** -1..1, a straight line in between (a neuron that saturates). */
function squash(z: number): number {
  return z < -1 ? -1 : z > 1 ? 1 : z;
}

/** The push the brain with these dials chooses in state s, in newtons. */
function decide(dials: Float64Array, s: State): number {
  const i0 = s.x / TRACK_M;
  const i1 = s.v / 2;
  const i2 = s.angle / FALL_RAD;
  const i3 = s.spin / 2;
  let out = dials[DIALS - 1]!;
  for (let h = 0; h < HIDDEN; h++) {
    const o = h * 5;
    const z =
      dials[o]! * i0 + dials[o + 1]! * i1 + dials[o + 2]! * i2 + dials[o + 3]! * i3 + dials[o + 4]!;
    out += dials[HIDDEN * 5 + h]! * squash(z);
  }
  return MAX_PUSH_N * squash(out);
}

// ------------------------------------------------------------- the score

/** A test: where the cart and pole start, and how hard (newtons) the wind pushes at 10 s. */
interface Test {
  readonly start: State;
  readonly gust: number;
}

/** Four tests: the pole starts leaning, two carts start off-centre, and each gets a gust at 10 s. */
const TESTS: readonly Test[] = [
  { start: { x: 0, v: 0, angle: 0.15, spin: 0 }, gust: -8 },
  { start: { x: 0, v: 0, angle: -0.15, spin: 0 }, gust: 8 },
  { start: { x: 1.5, v: 0, angle: 0.05, spin: 0.3 }, gust: 6 },
  { start: { x: -1.5, v: 1, angle: -0.05, spin: 0 }, gust: -6 },
];
const GUST_TICK = 10 / TICK_S;
const GUST_TICKS = 10; // the gust lasts 0.2 s
const MAX_SCORE = TESTS.length * SECONDS;

/** The push on the cart at tick t: the brain's, plus the gust while it blows. */
function pushAt(dials: Float64Array, s: State, test: Test, t: number): number {
  return decide(dials, s) + (t >= GUST_TICK && t < GUST_TICK + GUST_TICKS ? test.gust : 0);
}

/**
 * Points for one test: each tick the pole stays up earns its 0.02 s, scaled
 * by how close the cart is to the middle (full points in the middle, none at
 * the end of the track). Ends when the pole falls or the cart runs off.
 */
function points(dials: Float64Array, test: Test): number {
  const st = test.start;
  const s: State = { x: st.x, v: st.v, angle: st.angle, spin: st.spin };
  let sum = 0;
  for (let t = 0; t < TICKS; t++) {
    tick(s, pushAt(dials, s, test, t));
    if (fallen(s)) break;
    sum += TICK_S * (1 - Math.abs(s.x) / TRACK_M);
  }
  return sum;
}

/** The score: points summed over the four tests, at full precision (rounded only when printed). Higher is better. */
function score(dials: Float64Array): number {
  let total = 0;
  for (const test of TESTS) total += points(dials, test);
  return total;
}

// ------------------------------------------------------------- the search

const ga = GA.makeExn({
  representation: RealVector.makeExn(RealVector.box(DIALS, -2, 2)),
  fitness: score,
  sense: "maximize",
  populationSize: 50,
  seed: 1n,
});

// ------------------------------------------------------------- the report

const fmt = (x: number): string => V.oneDecimal(x);

console.log("A 25-dial brain learns to balance a pole on a cart.");
console.log("");
console.log("Possible brains at 201 positions per dial: 201^25, about 3.8 x 10^57.");
console.log(
  "Score: seconds the pole stays up over " +
    String(TESTS.length) +
    " tests of " +
    String(SECONDS) +
    " s, with a gust of wind at 10 s.",
);
console.log("Each second counts in full with the cart at the centre of the track, less the");
console.log(
  "further the cart drifts, and nothing at the ends. Scores are out of " +
    String(MAX_SCORE) +
    ", a ceiling",
);
console.log("no brain reaches: two tests start with the cart off-centre.");
console.log('In the progress lines on stderr, "best" is this score; higher is better.');
console.log("");
// The search runs here, after the introduction, so the progress lines on stderr
// follow the lines that explain them.
const report = Progress.reporter();
const perRound: number[] = [];
let firstBest: Float64Array = new Float64Array(DIALS);
// F hashes the whole run to the last bit, for this repository's golden tests.
const fp = F.make();
const out = GA.run(ga, [Stop.generations(100)], {
  ...report,
  onStep: (step) => {
    report.onStep(step);
    F.addStep(fp, ga, step);
    perRound.push(step.bestEver.fitness);
    // bestEver.genome is a private clone the engine never writes again.
    if (step.generation === 0) firstBest = step.bestEver.genome;
  },
});
F.addReals(fp, GA.population(ga));

console.log("round   score of the best brain so far");
for (let g = 0; g < perRound.length; g++) {
  const last = g === perRound.length - 1;
  if (g < 5 || g % 10 === 0 || last) {
    const v = perRound[g]!;
    console.log(
      V.padStart(String(g), 5) + "   " + V.bar(v, MAX_SCORE, 40) + " " + V.padStart(fmt(v), 4),
    );
  }
}
console.log("");

interface Frame {
  readonly t: number;
  readonly x: number;
  readonly angle: number;
}

/** The first test, recorded every tick until the pole falls or time runs out. */
function trace(dials: Float64Array): Frame[] {
  const test = TESTS[0]!;
  const st = test.start;
  const s: State = { x: st.x, v: st.v, angle: st.angle, spin: st.spin };
  const frames: Frame[] = [{ t: 0, x: s.x, angle: s.angle }];
  for (let t = 1; t <= TICKS; t++) {
    tick(s, pushAt(dials, s, test, t - 1));
    frames.push({ t: Math.round(t * TICK_S * 100) / 100, x: s.x, angle: s.angle });
    if (fallen(s)) break;
  }
  return frames;
}

const COLS = 49; // track width in characters: 2 * 24 + 1, the centre in the middle

/** The track at one moment: the cart as [ ] and the pole as / | \ by its lean. */
function filmLine(f: Frame): string {
  const at = Math.round(((f.x + TRACK_M) / (2 * TRACK_M)) * (COLS - 1));
  const pole = f.angle > 0.03 ? "/" : f.angle < -0.03 ? "\\" : "|";
  let s = "";
  for (let i = 0; i < COLS; i++) {
    if (i === at) s += pole;
    else if (i === at - 1) s += "[";
    else if (i === at + 1) s += "]";
    else s += i === (COLS - 1) / 2 ? ":" : ".";
  }
  return s;
}

/** Prints test 1 as a film: the frames `show` picks, plus the last moment. */
function film(title: string, frames: readonly Frame[], show: (tick: number) => boolean): void {
  console.log(title);
  const last = frames.length - 1;
  for (let i = 0; i <= last; i++) {
    if (!show(i) && i !== last) continue;
    const f = frames[i]!;
    let note = "";
    if (i === GUST_TICK + 1) note = " <- gust of wind";
    if (i === last)
      note = fallen({ x: f.x, v: 0, angle: f.angle, spin: 0 }) ? " fell" : " still up";
    console.log(V.padStart(String(f.t), 5) + " s  |" + filmLine(f) + "|" + note);
  }
  console.log("");
}

const before = trace(firstBest);
const after = trace(out.best.genome);
const startDeg = V.oneDecimal((TESTS[0]!.start.angle * 180) / Math.PI);
console.log("Test 1: the pole starts " + startDeg + " degrees to the right.");
console.log("The cart is [ ], the pole / | \\ by its lean, : is the middle of the track.");
console.log("");
film(
  "Best brain of round 0 (score " + fmt(perRound[0]!) + "), every 0.1 s:",
  before,
  (i) => i % 5 === 0,
);
film(
  "Best brain after round " +
    String(out.generation) +
    " (score " +
    fmt(out.best.fitness) +
    "), every second, and closely after the gust:",
  after,
  (i) => i % 50 === 0 || (i > GUST_TICK && i <= GUST_TICK + 40 && i % 5 === 1),
);
console.log(
  "genetic tried " +
    V.groupDigits(BigInt(out.evaluations)) +
    " brains in " +
    String(out.generation) +
    " rounds, the limit it was given.",
);
console.log("");
console.log("You could use the same recipe to tune anything you can simulate and score:");
console.log("- a thermostat or oven controller that should reach a temperature without overshoot");
console.log("- a drone, robot arm or self-parking car in a simulator");
console.log("- the timing of traffic lights in a traffic simulation");
console.log("- the strategy of a game bot, scored by games won");

// ------------------------------------------- optional picture files (flags)

// The picture is 416 units wide; its text is sized to read at 12 px or more on
// a phone, and titles one unit larger.
const PICTURE_W = 416;
const FONT = String(V.legibleFontSize(PICTURE_W));
const TITLE_FONT = String(V.legibleFontSize(PICTURE_W) + 1);

interface Series {
  readonly label: string;
  readonly cls: string;
  readonly points: readonly V.Point[];
}

/** A line chart over 0..SECONDS with a shaded band of allowed values (+-limit). */
function lineChart(
  title: string,
  yLabel: string,
  limit: number,
  series: readonly Series[],
): string {
  const width = 400;
  const height = 220;
  const left = 56;
  const right = 16;
  const top = 28;
  const bottom = 40;
  const w = width - left - right;
  const h = height - top - bottom;
  const yMax = limit * 1.25;
  const sx = (t: number): number => left + (t / SECONDS) * w;
  const sy = (y: number): number => top + h / 2 - (y / yMax) * (h / 2);
  let s =
    '<text class="t" font-size="' +
    TITLE_FONT +
    '" font-weight="600" x="0" y="16">' +
    V.esc(title) +
    "</text>\n" +
    '<rect class="soft" x="' +
    String(left) +
    '" y="' +
    V.n1(sy(limit)) +
    '" width="' +
    String(w) +
    '" height="' +
    V.n1(sy(-limit) - sy(limit)) +
    '" opacity="0.6"/>\n';
  for (const y of [-limit, 0, limit]) {
    s +=
      '<line class="grid" x1="' +
      String(left) +
      '" x2="' +
      String(left + w) +
      '" y1="' +
      V.n1(sy(y)) +
      '" y2="' +
      V.n1(sy(y)) +
      '"/>' +
      '<text class="t2" font-size="' +
      FONT +
      '" text-anchor="end" x="' +
      String(left - 6) +
      '" y="' +
      V.n1(sy(y)) +
      '" dy="4">' +
      V.oneDecimal(y) +
      "</text>\n";
  }
  for (let t = 0; t <= SECONDS; t += 5) {
    s +=
      '<text class="t2" font-size="' +
      FONT +
      '" text-anchor="middle" x="' +
      V.n1(sx(t)) +
      '" y="' +
      String(top + h + 18) +
      '">' +
      String(t) +
      "</text>\n";
  }
  s +=
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="middle" x="' +
    V.n1(left + w / 2) +
    '" y="' +
    String(height - 4) +
    '">seconds</text>\n' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="middle" transform="translate(14 ' +
    V.n1(top + h / 2) +
    ') rotate(-90)">' +
    V.esc(yLabel) +
    "</text>\n";
  for (const ser of series) {
    let d = "";
    for (let i = 0; i < ser.points.length; i++) {
      const p = ser.points[i]!;
      const y = Math.max(-yMax, Math.min(yMax, p.y));
      d += (i === 0 ? "M" : "L") + V.n1(sx(p.x)) + " " + V.n1(sy(y));
    }
    s += '<path class="line" style="stroke:var(' + ser.cls + ')" d="' + d + '"/>\n';
    const last = ser.points[ser.points.length - 1]!;
    if (last.x < SECONDS) {
      s +=
        '<circle class="' +
        (ser.cls === "--s2" ? "dot2" : "dot") +
        '" r="4" cx="' +
        V.n1(sx(last.x)) +
        '" cy="' +
        V.n1(sy(Math.max(-yMax, Math.min(yMax, last.y)))) +
        '"><title>' +
        V.esc(ser.label + ": fell at " + fmt(last.x) + " s") +
        "</title></circle>\n";
    }
  }
  return s;
}

/** A legend: a coloured swatch and its label for each series, one per row. */
function legend(items: readonly { readonly cls: string; readonly label: string }[]): string {
  let s = "";
  const x = 0;
  let y = 0;
  for (const it of items) {
    s +=
      '<rect class="' +
      it.cls +
      '" x="' +
      String(x) +
      '" y="' +
      String(y + 4) +
      '" width="14" height="4"/>' +
      '<text class="t2" font-size="' +
      FONT +
      '" x="' +
      String(x + 20) +
      '" y="' +
      String(y + 10) +
      '">' +
      V.esc(it.label) +
      "</text>";
    y += 18;
  }
  return s;
}

const DEG = 180 / Math.PI;
const beforeLabel = "best of round 0";
const afterLabel = "best of round " + String(out.generation);
const angleChart = lineChart("How far the pole leans (degrees)", "lean", 12, [
  { label: beforeLabel, cls: "--s2", points: before.map((f) => ({ x: f.t, y: f.angle * DEG })) },
  { label: afterLabel, cls: "--s1", points: after.map((f) => ({ x: f.t, y: f.angle * DEG })) },
]);
const cartChart = lineChart("Where the cart is (metres from the centre)", "position", TRACK_M, [
  { label: beforeLabel, cls: "--s2", points: before.map((f) => ({ x: f.t, y: f.x })) },
  { label: afterLabel, cls: "--s1", points: after.map((f) => ({ x: f.t, y: f.x })) },
]);
const key = legend([
  { cls: "s2", label: beforeLabel + " (score " + fmt(perRound[0]!) + ")" },
  { cls: "s1", label: afterLabel + " (score " + fmt(out.best.fitness) + ")" },
]);

/** The problem as a picture: the cart on its track, the pole, the 12-degree fall limit and the points per second. */
function poleDiagram(): string {
  const mid = 200;
  const trackY = 112;
  const sx = (m: number): number => mid + (m / TRACK_M) * 180;
  const hingeY = trackY - 24;
  const len = 72;
  const lean = TESTS[0]!.start.angle;
  const fall = FALL_RAD;
  const tip = (a: number): string =>
    V.n1(mid + len * sin(a)) + '" y2="' + V.n1(hingeY - len * cos(a));
  return (
    // Points per second: full at the centre, nothing at either end.
    '<polygon class="soft" points="' +
    V.n1(sx(-TRACK_M)) +
    " " +
    String(trackY + 30) +
    " " +
    String(mid) +
    " " +
    String(trackY + 8) +
    " " +
    V.n1(sx(TRACK_M)) +
    " " +
    String(trackY + 30) +
    '"/>\n' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="middle" x="' +
    String(mid) +
    '" y="' +
    String(trackY + 46) +
    '">points per second: full at the centre, none at the ends</text>\n' +
    '<line class="axis" x1="' +
    V.n1(sx(-TRACK_M)) +
    '" x2="' +
    V.n1(sx(TRACK_M)) +
    '" y1="' +
    String(trackY) +
    '" y2="' +
    String(trackY) +
    '"/>\n' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="start" x="' +
    V.n1(sx(-TRACK_M)) +
    '" y="' +
    String(trackY - 6) +
    '">end</text>' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="end" x="' +
    V.n1(sx(TRACK_M)) +
    '" y="' +
    String(trackY - 6) +
    '">end</text>\n' +
    // The 12-degree limits, dashed.
    '<line class="axis" style="stroke-dasharray:4 4" x1="' +
    String(mid) +
    '" y1="' +
    String(hingeY) +
    '" x2="' +
    tip(-fall) +
    '"/>' +
    '<line class="axis" style="stroke-dasharray:4 4" x1="' +
    String(mid) +
    '" y1="' +
    String(hingeY) +
    '" x2="' +
    tip(fall) +
    '"/>\n' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="start" x="' +
    V.n1(mid + len * sin(fall) + 8) +
    '" y="' +
    V.n1(hingeY - len * cos(fall) + 4) +
    '">falls past 12 degrees</text>\n' +
    // The pole as it starts test 1, and the cart.
    '<line style="stroke:var(--text);stroke-width:4;stroke-linecap:round" x1="' +
    String(mid) +
    '" y1="' +
    String(hingeY) +
    '" x2="' +
    tip(lean) +
    '"/>\n' +
    '<rect class="s1" x="' +
    String(mid - 30) +
    '" y="' +
    String(hingeY) +
    '" width="60" height="20" rx="3"/>' +
    '<circle class="t" r="4" cx="' +
    String(mid) +
    '" cy="' +
    String(hingeY) +
    '"/>\n' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="end" x="' +
    String(mid - 40) +
    '" y="' +
    String(hingeY + 14) +
    '">push left</text>' +
    '<text class="t2" font-size="' +
    FONT +
    '" text-anchor="start" x="' +
    String(mid + 40) +
    '" y="' +
    String(hingeY + 14) +
    '">or right</text>\n'
  );
}

const diagram = poleDiagram();
const roundPoints: V.Point[] = [];
for (let g = 0; g < perRound.length; g++) {
  if (g === 0 || g === perRound.length - 1 || perRound[g] !== perRound[g - 1]) {
    roundPoints.push({ x: g, y: perRound[g]! });
  }
}
const roundChart = V.stepChart(roundPoints, {
  width: 400,
  height: 200,
  fontSize: V.legibleFontSize(PICTURE_W),
  xLabel: "round",
  yLabel: "score (out of " + String(MAX_SCORE) + ")",
  tip: (p) => "round " + String(p.x) + ": score " + fmt(p.y),
});

const svg = V.svgFile(
  PICTURE_W,
  684,
  '<g transform="translate(8 8)">' +
    diagram +
    "</g>\n" +
    '<text class="t" font-size="' +
    TITLE_FONT +
    '" font-weight="600" x="8" y="194">Best score so far, round by round</text>\n' +
    '<g transform="translate(8 202)">' +
    roundChart +
    "</g>\n" +
    '<g transform="translate(12 418)">' +
    key +
    "</g>\n" +
    '<g transform="translate(8 456)">' +
    angleChart +
    "</g>\n",
);
const html = V.htmlPage(
  "A tiny brain learns to balance a pole",
  "<h1>A tiny brain learns to balance a pole</h1>\n" +
    "<p>A cart on a track carries a pole on a hinge. A brain of 25 dials looks at the cart " +
    "and the pole 50 times a second and decides how hard to push. Nobody told it how: " +
    "genetic only scored each brain by the seconds the pole stayed up over four 20-second " +
    "tests, each second counting in full with the cart at the centre of the track and less " +
    "the further it drifted (out of 80), and kept improving the best ones.</p>\n" +
    "<figure>" +
    V.svgInline(400, 170, "a cart on a track with a pole on a hinge, leaning right", diagram) +
    "<figcaption>The problem. The pole falls once it leans past 12 degrees, and the cart " +
    "crashes at either end of the track.</figcaption></figure>\n" +
    "<h2>How the best score grew, round by round</h2>\n" +
    "<figure>" +
    V.svgInline(400, 200, "best score so far against the round", roundChart) +
    "<figcaption>The line steps up whenever a better brain turns up.</figcaption></figure>\n" +
    "<h2>The first and the last best brain, side by side</h2>\n" +
    "<p>Below is the first test: the pole starts leaning right, and at 10 seconds " +
    "a gust of wind shoves the cart. The shaded band is what counts as still balancing.</p>\n" +
    '<p style="display:flex;flex-wrap:wrap;gap:4px 24px;font-size:.875rem;color:var(--text-2)">' +
    '<span><span style="display:inline-block;width:14px;height:4px;vertical-align:middle;' +
    'margin-right:6px;background:var(--s2)"></span>' +
    V.esc(beforeLabel + " (score " + fmt(perRound[0]!) + ")") +
    "</span>" +
    '<span><span style="display:inline-block;width:14px;height:4px;vertical-align:middle;' +
    'margin-right:6px;background:var(--s1)"></span>' +
    V.esc(afterLabel + " (score " + fmt(out.best.fitness) + ")") +
    "</span></p>\n" +
    '<div class="cols">\n<figure>' +
    V.svgInline(400, 220, "pole lean over time for both brains", angleChart) +
    "<figcaption>The round-0 brain lets the pole fall within a " +
    "second. The final brain catches it, holds it near upright, and recovers from the " +
    "gust.</figcaption></figure>\n" +
    "<figure>" +
    V.svgInline(400, 220, "cart position over time for both brains", cartChart) +
    "<figcaption>The final brain also brings the cart back towards the middle of the " +
    "track, because running off the end counts as a fall.</figcaption></figure>\n</div>\n" +
    "<h2>You could use this for</h2>\n<ul>" +
    "<li>a thermostat or oven controller that should reach a temperature without overshoot</li>" +
    "<li>a drone, robot arm or self-parking car in a simulator</li>" +
    "<li>the timing of traffic lights in a traffic simulation</li>" +
    "<li>the strategy of a game bot, scored by games won</li></ul>\n" +
    '<p class="note">Made by examples/stories/balance-a-pole.ts with seed ' +
    String(out.seed) +
    ".</p>\n",
);
await V.savePictures(html, svg);
console.log(F.line(fp));
