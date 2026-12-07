// Paint a picture with 50 see-through circles.
//
// The everyday problem: you have a small picture (here a 32 x 32 smiley drawn
// in code) and a box of 50 tinted, see-through paper circles. Where should
// each circle go, how big should it be and how dark, so that the stack looks
// as much like the picture as possible?
//
// Why not try every arrangement? Each circle has a position (32 x 32 spots),
// a size (say 10 choices), a shade (say 16) and a see-through level (say 4):
// 655,360 ways to place ONE circle. For 50 circles that is 655,360^50, a
// 291-digit number. The program prints how long checking them all would take.
//
// What genetic does instead: start with 50 random stacks of circles and score
// each by how close it looks to the picture. Keep the better stacks, mix two
// good ones into a new one, give it a small random tweak, and repeat for 3,000
// rounds. Nobody tells it where the eyes are; the score alone pulls the
// circles into place.
//
// What you will see: the picture and the best stack after rounds 0, 100,
// 1,000 and 3,000, drawn with characters (a darker character is a darker
// pixel), and how alike each one is. A live progress report goes to stderr.
//
// Want real pictures? `--html shapes.html` writes a page with the images and
// a chart of the score over the rounds; `--svg shapes.svg` writes just the
// images. Both files work offline and are written on every runtime, including
// a scriptc native build.
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as RealVector from "genetic/RealVector";
import * as Stop from "genetic/Stop";
import * as V from "../visual/svg.ts";
import * as F from "../visual/fingerprint.ts";

const SIZE = 32;
const PIXELS = SIZE * SIZE;
const CIRCLES = 50;
/** Each circle is 5 numbers in [0, 1]: x, y, size, shade (0 = black), see-through level. */
const GENES = 5;
const ROUNDS = 3000;
const SNAPSHOTS: readonly number[] = [0, 100, 1000];

// ---------------------------------------------------------------- the target

/** Whether the point (px, py) lies inside the circle; exact arithmetic only. */
function inside(px: number, py: number, cx: number, cy: number, r: number): boolean {
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

/** Brightness 0 (black) .. 1 (white) of one point of the smiley. */
function smileyAt(x: number, y: number): number {
  const c = SIZE / 2;
  if (!inside(x, y, c, c, 14)) return 1; // white paper
  if (inside(x, y, c - 5, c - 4, 3) || inside(x, y, c + 5, c - 4, 3)) return 0.05; // eyes
  const mouth = inside(x, y, c, c + 1, 9) && !inside(x, y, c, c - 1, 7.5) && y > c + 2;
  if (mouth) return 0.05;
  return 0.6; // grey face
}

/** The target, 4 samples per pixel so the edges are soft. */
function drawTarget(): Float64Array {
  const img = new Float64Array(PIXELS);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const s =
        smileyAt(x + 0.25, y + 0.25) +
        smileyAt(x + 0.75, y + 0.25) +
        smileyAt(x + 0.25, y + 0.75) +
        smileyAt(x + 0.75, y + 0.75);
      img[y * SIZE + x] = s / 4;
    }
  }
  return img;
}

const target = drawTarget();

// ----------------------------------------------------- painting a candidate

interface Circle {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly shade: number;
  readonly alpha: number;
}

/** Circle k of a genome, in pixel units. */
function circle(genome: Float64Array, k: number): Circle {
  const o = k * GENES;
  return {
    cx: genome[o]! * SIZE,
    cy: genome[o + 1]! * SIZE,
    r: 1 + genome[o + 2]! * 14,
    shade: genome[o + 3]!,
    alpha: 0.3 + genome[o + 4]! * 0.7,
  };
}

/** Paints the circles of `genome` onto `canvas` (white first), in order. */
function paint(genome: Float64Array, canvas: Float64Array): void {
  canvas.fill(1);
  for (let k = 0; k < CIRCLES; k++) {
    const o = k * GENES;
    const cx = genome[o]! * SIZE;
    const cy = genome[o + 1]! * SIZE;
    const r = 1 + genome[o + 2]! * 14;
    const shade = genome[o + 3]!;
    const alpha = 0.3 + genome[o + 4]! * 0.7;
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(SIZE - 1, Math.floor(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(SIZE - 1, Math.floor(cy + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (inside(x + 0.5, y + 0.5, cx, cy, r)) {
          const i = y * SIZE + x;
          canvas[i] = canvas[i]! * (1 - alpha) + shade * alpha;
        }
      }
    }
  }
}

const scratch = new Float64Array(PIXELS);

/** The score: total squared difference from the target. Lower is better; 0 = identical. */
function difference(genome: Float64Array): number {
  paint(genome, scratch);
  let sum = 0;
  for (let i = 0; i < PIXELS; i++) {
    const d = scratch[i]! - target[i]!;
    sum += d * d;
  }
  return sum;
}

/** "How alike" in percent, one decimal: 100 = identical, 0 = black against white everywhere. */
function likeness(diff: number): number {
  return Math.round((1 - Math.sqrt(diff / PIXELS)) * 1000) / 10;
}

// ------------------------------------------------------------- the search

const ga = GA.makeExn({
  representation: RealVector.makeExn({
    ...RealVector.box(CIRCLES * GENES, 0, 1),
    mutation: { kind: "gaussian", sigma: 0.1, rate: 2 / (CIRCLES * GENES) },
    crossover: { kind: "uniform" },
  }),
  fitness: difference,
  sense: "minimize",
  populationSize: 50,
  replacement: "plus", // keep the best 50 of parents and children together
  seed: 5n,
});

interface Snapshot {
  readonly round: number;
  readonly genome: Float64Array;
  readonly diff: number;
}

// ------------------------------------------------------------- the report

const SHADES = "@%#*+=-:. "; // dark .. light

/** One text row per two pixel rows (characters are about twice as tall as wide). */
function asciiRows(img: Float64Array): string[] {
  const rows: string[] = [];
  for (let y = 0; y < SIZE; y += 2) {
    let line = "";
    for (let x = 0; x < SIZE; x++) {
      const v = (img[y * SIZE + x]! + img[(y + 1) * SIZE + x]!) / 2;
      line += SHADES.charAt(Math.min(SHADES.length - 1, Math.floor(v * SHADES.length)));
    }
    rows.push(line);
  }
  return rows;
}

function rendered(genome: Float64Array): Float64Array {
  const img = new Float64Array(PIXELS);
  paint(genome, img);
  return img;
}

function caption(s: Snapshot): string {
  return "round " + V.groupDigits(BigInt(s.round)) + ": " + String(likeness(s.diff)) + "% alike";
}

interface Panel {
  readonly title: string;
  readonly img: Float64Array;
}

/** Prints panels side by side, three to a row. */
function printPanels(list: readonly Panel[]): void {
  for (let first = 0; first < list.length; first += 3) {
    const group = list.slice(first, first + 3);
    const art = group.map((p) => asciiRows(p.img));
    console.log(group.map((p) => V.padEnd(p.title, SIZE)).join("   "));
    for (let r = 0; r < SIZE / 2; r++) console.log(art.map((a) => a[r]!).join("   "));
    console.log("");
  }
}

console.log("50 see-through circles learn to paint a 32x32 smiley.");
console.log("");
// Every stack, at the coarse choices of the header: 655,360 placements per circle.
const stacks = V.power(655_360n, CIRCLES);
const ageOfUniverseNs = 13_800_000_000n * 31_557_600n * 1_000_000_000n;
console.log(
  "Possible stacks: 655,360^50, a " + String(stacks.toString().length) + "-digit number.",
);
console.log(
  "Checking a billion a second would take a " +
    String((stacks / ageOfUniverseNs).toString().length) +
    "-digit number of times the age of the universe.",
);
console.log("");
console.log("The search scores a stack by adding up, pixel by pixel, the squared difference");
console.log("in grey between the stack and the picture: 0 means identical, lower is better.");
console.log('In the progress lines on stderr, "best" is that total; the "% alike" figures below');
console.log(
  "turn it into a percentage: 100% x (1 - square root of (best / " +
    V.groupDigits(BigInt(PIXELS)) +
    " pixels)).",
);
console.log("");
const snapshots: Snapshot[] = [];
/** Likeness of the best stack after each round, for the chart. */
const history: number[] = [];
// The search runs here, after the introduction, so the progress lines on stderr
// follow the lines that explain them.
const report = Progress.reporter();
// F hashes the whole run to the last bit, for this repository's golden tests.
const fp = F.make();
const out = GA.run(ga, [Stop.generations(ROUNDS)], {
  ...report,
  onStep: (step) => {
    report.onStep(step);
    F.addStep(fp, ga, step);
    history.push(likeness(step.bestEver.fitness));
    if (SNAPSHOTS.includes(step.generation)) {
      // bestEver.genome is a private clone the engine never writes again.
      snapshots.push({
        round: step.generation,
        genome: step.bestEver.genome,
        diff: step.bestEver.fitness,
      });
    }
  },
});
F.addReals(fp, GA.population(ga));
snapshots.push({
  round: out.generation,
  genome: out.best.genome,
  diff: out.best.fitness,
});
const panels: Panel[] = [{ title: "the picture", img: target }];
for (const s of snapshots) panels.push({ title: caption(s), img: rendered(s.genome) });
printPanels(panels);
console.log(
  "genetic scored " +
    V.groupDigits(BigInt(out.evaluations)) +
    " stacks in " +
    V.groupDigits(BigInt(out.generation)) +
    " rounds and went from " +
    String(likeness(snapshots[0]!.diff)) +
    "% to " +
    String(likeness(out.best.fitness)) +
    "% alike.",
);
console.log("");
console.log("You could use the same recipe whenever you can draw a guess and score it:");
console.log("- squeeze an image or icon into a few dozen shapes for a tiny file");
console.log("- arrange tiles, stickers or plants so the result matches a sketch");
console.log("- set the brightness of each lamp in a room to match a lighting plan");
console.log("- tune the settings of any drawing or rendering program to match a reference");

// ------------------------------------------- optional picture files (flags)

/** Grey level 0..1 as an SVG colour. */
function grey(v: number): string {
  const c = String(Math.round(Math.min(1, Math.max(0, v)) * 255));
  return "rgb(" + c + "," + c + "," + c + ")";
}

const CELL = 4; // SVG units per pixel: each image is 128 x 128
const IMG = SIZE * CELL;
const TILE_H = IMG + 28;

/** The target as SVG squares, one per non-white pixel. */
function pixelsSvg(img: Float64Array): string {
  let s = "";
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const v = img[y * SIZE + x]!;
      if (v === 1) continue; // the white backdrop is drawn once
      s +=
        '<rect x="' +
        String(x * CELL) +
        '" y="' +
        String(y * CELL) +
        '" width="' +
        String(CELL) +
        '" height="' +
        String(CELL) +
        '" fill="' +
        grey(v) +
        '"/>';
    }
  }
  return s;
}

/** A stack as its real SVG circles, painted in the same order as `paint`. */
function circlesSvg(genome: Float64Array): string {
  let s = "";
  for (let k = 0; k < CIRCLES; k++) {
    const c = circle(genome, k);
    s +=
      '<circle cx="' +
      V.n1(c.cx * CELL) +
      '" cy="' +
      V.n1(c.cy * CELL) +
      '" r="' +
      V.n1(c.r * CELL) +
      '" fill="' +
      grey(c.shade) +
      '" fill-opacity="' +
      String(Math.round(c.alpha * 100) / 100) +
      '"/>';
  }
  return s;
}

/** One image on white, clipped to its square, with a caption below; `id` must be unique per file. */
function tile(x: number, title: string, inner: string, id: string, fontSize = 14): string {
  const side = String(IMG);
  return (
    '<g transform="translate(' +
    String(x) +
    ' 0)">' +
    '<clipPath id="' +
    id +
    '"><rect width="' +
    side +
    '" height="' +
    side +
    '"/></clipPath>' +
    '<rect width="' +
    side +
    '" height="' +
    side +
    '" fill="#ffffff"/>' +
    '<g clip-path="url(#' +
    id +
    ')">' +
    inner +
    "</g>" +
    // The frame sits half a unit inside so its right and bottom edges are not cut off.
    '<rect class="axis" fill="none" x="0.5" y="0.5" width="' +
    String(IMG - 1) +
    '" height="' +
    String(IMG - 1) +
    '"/>' +
    '<text class="t2" font-size="' +
    String(fontSize) +
    '" x="0" y="' +
    String(IMG + 19) +
    '">' +
    V.esc(title) +
    "</text></g>\n"
  );
}

function snapshotTitle(s: Snapshot): string {
  return "round " + V.groupDigits(BigInt(s.round)) + ": " + String(likeness(s.diff)) + "%";
}

// The SVG file: the picture and every snapshot, three to a row (about 400
// wide, so the captions stay readable on a phone); a short last row is centred.
const GAP = 12;
const PER_ROW = 3;
const ROW_W = PER_ROW * (IMG + GAP) - GAP;
const tiles: { readonly title: string; readonly inner: string }[] = [
  { title: "the picture", inner: pixelsSvg(target) },
];
for (const s of snapshots) tiles.push({ title: snapshotTitle(s), inner: circlesSvg(s.genome) });
let stripBody = "";
for (let i = 0; i < tiles.length; i++) {
  const row = Math.floor(i / PER_ROW);
  const inRow = Math.min(PER_ROW, tiles.length - row * PER_ROW);
  const left = (ROW_W - (inRow * (IMG + GAP) - GAP)) / 2;
  const t = tiles[i]!;
  stripBody +=
    '<g transform="translate(0 ' +
    String(row * (TILE_H + GAP)) +
    ')">' +
    tile(
      left + (i % PER_ROW) * (IMG + GAP),
      t.title,
      t.inner,
      "s" + String(i),
      // The whole strip shrinks to a phone column; the HTML tiles below do not.
      V.legibleFontSize(ROW_W),
    ) +
    "</g>\n";
}
const rows = Math.ceil(tiles.length / PER_ROW);
const svg = V.svgFile(ROW_W, rows * (TILE_H + GAP) - GAP, stripBody);

// The HTML page: the same images in a grid that wraps on narrow screens, and the chart.
let gallery =
  '<div style="display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(140px,1fr))">\n' +
  "<figure>" +
  V.svgInline(
    IMG,
    TILE_H,
    "the target picture, a smiley",
    tile(0, "the picture", pixelsSvg(target), "h0"),
  ) +
  "</figure>\n";
for (let i = 0; i < snapshots.length; i++) {
  const s = snapshots[i]!;
  const label = "best stack of circles after round " + String(s.round);
  const body = tile(0, snapshotTitle(s), circlesSvg(s.genome), "h" + String(i + 1));
  gallery += "<figure>" + V.svgInline(IMG, TILE_H, label, body) + "</figure>\n";
}
gallery += "</div>\n";

const points: V.Point[] = [];
for (let g = 0; g < history.length; g++) {
  if (g === 0 || g === history.length - 1 || history[g] !== history[g - 1]) {
    points.push({ x: g, y: history[g]! });
  }
}
const chart = V.stepChart(points, {
  width: 400,
  height: 260,
  xLabel: "round",
  yLabel: "% alike",
  tip: (p) => "round " + String(p.x) + ": " + String(p.y) + "% alike",
});

const html = V.htmlPage(
  "50 circles paint a smiley",
  "<h1>50 see-through circles learn to paint a smiley</h1>\n" +
    "<p>The search may put 50 grey, see-through circles anywhere on a 32 by 32 canvas. " +
    "It never sees the smiley as a shape. It only gets a score for how alike each stack " +
    "looks, pixel by pixel, and from that score alone it moves circles into eyes, a mouth " +
    "and a face.</p>\n" +
    gallery +
    '<p class="note">Each stack is drawn here as its real circles. The search scored them ' +
    "on the 32 by 32 pixel grid, so the edges here look sharper than what it saw.</p>\n" +
    "<h2>How alike the best stack was, round by round</h2>\n" +
    "<figure>" +
    V.svgInline(400, 260, "likeness of the best stack against the round", chart) +
    "<figcaption>The line steps up whenever a better stack turns up. Most of the gain " +
    "comes early; later rounds polish the details.</figcaption></figure>\n" +
    "<h2>You could use this for</h2>\n<ul>" +
    "<li>squeezing an image or icon into a few dozen shapes for a tiny file</li>" +
    "<li>arranging tiles, stickers or plants so the result matches a sketch</li>" +
    "<li>setting the brightness of each lamp in a room to match a lighting plan</li>" +
    "<li>tuning the settings of any drawing or rendering program to match a reference</li>" +
    "</ul>\n" +
    '<p class="note">Made by examples/stories/picture-from-shapes.ts with seed ' +
    String(out.seed) +
    ".</p>\n",
);
await V.savePictures(html, svg);
console.log(F.line(fp));
