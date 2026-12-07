// Writing a week of shifts for a small cafe.
//
// The everyday problem: the cafe opens 7 days a week in three shifts
// (morning, midday, evening), and each shift needs 2 of its 8 staff. Some
// rules must never be broken: nobody works when they said they can't, each
// shift has someone with the keys, nobody works all three shifts of a day,
// and nobody closes in the evening and opens again the next morning. Other
// rules are wishes: give everyone close to the number of shifts they asked
// for, avoid shifts people said they dislike, and avoid a morning plus an
// evening with a long unpaid gap in between.
//
// Why not try every rota? Each shift can go to any of 28 pairs of people,
// and there are 21 shifts: 28 x 28 x ... (21 times), a 31-digit number. A
// computer checking a billion a second would need over 5,000 times the age
// of the universe.
//
// What you will see: the count, the number of broken must-rules dropping to
// zero round by round, a progress line every 100 rounds, the finished rota as
// a table, each person's shifts against their wish, and problems of the
// same shape.
//
// Pictures: `node examples/stories/shifts.ts --html shifts.html` writes a
// page with the rota and two charts of the search (broken rules, then unmet
// wishes); `--svg shifts.svg` writes the rota and the broken-rules chart.
// Both work offline.
import * as GA from "genetic/GA";
import * as Progress from "genetic/Progress";
import * as Random from "genetic/Random";
import type { Representation } from "genetic/Representation";
import * as Stop from "genetic/Stop";
import * as Visual from "../visual/svg.ts";
import * as F from "../visual/fingerprint.ts";

const DAYS: readonly string[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const PARTS: readonly string[] = ["morning", "midday", "evening"];
const SHIFTS = DAYS.length * PARTS.length; // 21; shift s is day s/3, part s%3
const PER_SHIFT = 2;
const SLOTS = SHIFTS * PER_SHIFT; // 42 places on the rota

interface Person {
  readonly name: string;
  /** Shifts per week they asked for. */
  readonly wants: number;
  /** Holds keys: can open and close. */
  readonly keys: boolean;
  /** Per day Mon..Sun: the parts they can work, "m" morning, "d" midday, "e" evening. */
  readonly free: string;
  /** Shifts they would rather not have, as "Day part", e.g. "Sun morning". */
  readonly dislikes: readonly string[];
}

const STAFF: readonly Person[] = [
  {
    name: "Ana",
    wants: 6,
    keys: true,
    free: "mde mde mde mde mde mde ---",
    dislikes: ["Sat evening"],
  },
  {
    name: "Ben",
    wants: 6,
    keys: false,
    free: "mde mde mde mde mde mde mde",
    dislikes: ["Sun morning", "Mon morning"],
  },
  { name: "Chloe", wants: 5, keys: false, free: "md- md- md- md- md- mde mde", dislikes: [] },
  {
    name: "Dev",
    wants: 5,
    keys: true,
    free: "--- -de -de -de mde mde mde",
    dislikes: ["Fri evening"],
  },
  { name: "Ema", wants: 6, keys: true, free: "mde mde mde mde mde --- mde", dislikes: [] },
  {
    name: "Finn",
    wants: 4,
    keys: false,
    free: "--e --e --e --e --e mde mde",
    dislikes: ["Sat morning"],
  },
  {
    name: "Gus",
    wants: 5,
    keys: true,
    free: "mde mde --- mde mde mde mde",
    dislikes: ["Sun evening"],
  },
  { name: "Hana", wants: 5, keys: false, free: "mde mde mde --- --- mde mde", dislikes: [] },
];
const PEOPLE = STAFF.length;

const shiftName = (s: number): string => DAYS[Math.floor(s / 3)]! + " " + PARTS[s % 3]!;

// Lookup tables built once: can[p * SHIFTS + s] = 1 if person p can work shift s.
const can = new Uint8Array(PEOPLE * SHIFTS);
const dislike = new Uint8Array(PEOPLE * SHIFTS);
for (let p = 0; p < PEOPLE; p++) {
  const person = STAFF[p]!;
  for (let s = 0; s < SHIFTS; s++) {
    const day = person.free.split(" ")[Math.floor(s / 3)]!;
    if (day.charAt(s % 3) !== "-") can[p * SHIFTS + s] = 1;
    if (person.dislikes.includes(shiftName(s))) dislike[p * SHIFTS + s] = 1;
  }
}

// ---------------------------------------------------------------------------
// The rules. A rota is 42 numbers: rota[2s] and rota[2s + 1] are the two
// people on shift s.
// ---------------------------------------------------------------------------

const works = new Uint8Array(PEOPLE * SHIFTS); // scratch: works[p * SHIFTS + s]

function fillWorks(rota: Int32Array): void {
  works.fill(0);
  for (let k = 0; k < SLOTS; k++) works[rota[k]! * SHIFTS + (k >> 1)] = 1;
}

/** Must-rules broken (0 = a rota you can actually use). */
function broken(rota: Int32Array): number {
  fillWorks(rota);
  let n = 0;
  for (let s = 0; s < SHIFTS; s++) {
    const a = rota[2 * s]!;
    const b = rota[2 * s + 1]!;
    if (a === b) n++; // the same person twice on one shift
    if (can[a * SHIFTS + s] === 0) n++; // working when they can't
    if (b !== a && can[b * SHIFTS + s] === 0) n++;
    if (!STAFF[a]!.keys && !STAFF[b]!.keys) n++; // nobody with keys
  }
  for (let p = 0; p < PEOPLE; p++)
    for (let d = 0; d < DAYS.length; d++) {
      const base = p * SHIFTS + d * 3;
      const today = works[base]! + works[base + 1]! + works[base + 2]!;
      if (today === 3) n++; // all three shifts of the day
      if (d + 1 < DAYS.length && works[base + 2] === 1 && works[base + 3] === 1) n++; // close then open
    }
  return n;
}

/** Unmet wishes, in points (lower is better). */
function unhappiness(rota: Int32Array): number {
  fillWorks(rota);
  let points = 0;
  for (let p = 0; p < PEOPLE; p++) {
    let count = 0;
    for (let s = 0; s < SHIFTS; s++)
      if (works[p * SHIFTS + s] === 1) {
        count++;
        if (dislike[p * SHIFTS + s] === 1) points += 1; // a shift they dislike
      }
    points += 3 * Math.abs(count - STAFF[p]!.wants); // each shift more or fewer than asked
    for (let d = 0; d < DAYS.length; d++) {
      const base = p * SHIFTS + d * 3;
      if (works[base] === 1 && works[base + 1] === 0 && works[base + 2] === 1) points += 2; // gap day
    }
  }
  return points;
}

// ---------------------------------------------------------------------------
// How to make, copy, mix and tweak a rota (the library's Representation).
// ---------------------------------------------------------------------------

const rotas: Representation<Int32Array> = {
  create: (rng) => {
    const rota = new Int32Array(SLOTS);
    for (let k = 0; k < SLOTS; k++) rota[k] = Random.int(rng, PEOPLE);
    return rota;
  },
  clone: (src, reuse) => {
    const out = reuse ?? new Int32Array(SLOTS);
    out.set(src);
    return out;
  },
  // Mix two rotas: each shift (both people) comes from one parent or the other.
  crossover: (a, b, rng, reuse) => {
    const child = reuse ?? new Int32Array(SLOTS);
    for (let s = 0; s < SHIFTS; s++) {
      const from = Random.chance(rng, 0.5) ? a : b;
      child[2 * s] = from[2 * s]!;
      child[2 * s + 1] = from[2 * s + 1]!;
    }
    return child;
  },
  // A small random tweak: give one place to someone else, or swap two places.
  mutate: (rota, rng) => {
    const k = Random.int(rng, SLOTS);
    if (Random.chance(rng, 0.5)) {
      rota[k] = Random.int(rng, PEOPLE);
    } else {
      const j = Random.int(rng, SLOTS);
      const t = rota[k]!;
      rota[k] = rota[j]!;
      rota[j] = t;
    }
    return rota;
  },
};

console.log("WRITING A WEEK OF SHIFTS FOR A SMALL CAFE");
console.log(
  String(PEOPLE) +
    " staff, " +
    String(SHIFTS) +
    " shifts (7 days x morning, midday, evening), " +
    String(PER_SHIFT) +
    " people per shift.",
);
console.log("Must-rules: only when free, someone with keys on every shift, not all three");
console.log("shifts of a day, no closing in the evening and opening the next morning.");
console.log("Wishes: about the number of shifts each person asked for, no disliked shifts,");
console.log("no morning-and-evening days with a gap in between.");
console.log("");
const pairs = BigInt((PEOPLE * (PEOPLE - 1)) / 2);
console.log(
  "Each shift can go to any of " +
    String(pairs) +
    " pairs of people, for " +
    String(SHIFTS) +
    " shifts.",
);
for (const line of Visual.hopeless(Visual.power(pairs, SHIFTS), "rotas")) console.log(line);
console.log("");
console.log("The search keeps 200 candidate rotas. A rota that breaks a must-rule always");
console.log("ranks below one that breaks none; among those, fewer unmet wishes wins. Each");
console.log("round it mixes two good rotas shift by shift and makes small random tweaks.");
console.log('In the progress lines below, "best" is points of unmet wishes and "breaks');
console.log('rules by N" means N must-rules are still broken.');
console.log("");

const ga = GA.makeExn({
  representation: rotas,
  fitness: unhappiness,
  violation: broken,
  sense: "minimize",
  populationSize: 200,
  seed: 14n,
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
const brokenByRound: Visual.Point[] = [];
const wishesByRound: Visual.Point[] = [];
const milestones: string[] = [];
let lastBroken = -1;
// F hashes the whole run to the last bit, for this repository's golden tests.
const fp = F.make();
const out = GA.run(ga, [Stop.stagnation(300), Stop.generations(2_000)], {
  onStart: progress.onStart,
  onStep: (step) => {
    progress.onStep(step);
    F.addStep(fp, ga, step);
    const b = step.bestEver.violation;
    brokenByRound.push({ x: step.generation, y: b });
    if (b === 0) wishesByRound.push({ x: step.generation, y: step.bestEver.fitness });
    if (b !== lastBroken) {
      milestones.push(
        Visual.padStart(String(step.generation), 6) +
          Visual.padStart(String(b), 8) +
          "  " +
          Visual.bar(b, brokenByRound[0]!.y, 20),
      );
      lastBroken = b;
    }
  },
  onEnd: progress.onEnd,
});
F.addInts(fp, GA.population(ga));

const rota = out.best.genome;
console.log("");
console.log("Broken must-rules in the best rota so far (a line each time the count changed):");
console.log(" round  broken");
for (const line of milestones) console.log(line);
console.log("");
console.log(
  "Final rota: " +
    String(broken(rota)) +
    " broken must-rules, " +
    String(unhappiness(rota)) +
    (unhappiness(rota) === 1 ? " point" : " points") +
    " of unmet wishes, after scoring " +
    Visual.groupDigits(BigInt(out.evaluations)) +
    " rotas.",
);
console.log(Visual.lookedAt(Visual.power(pairs, SHIFTS), out.evaluations));
console.log("A * marks someone with keys.");
console.log("");

const who = (p: number): string => STAFF[p]!.name + (STAFF[p]!.keys ? "*" : "");
const cellText = (s: number): string => who(rota[2 * s]!) + " + " + who(rota[2 * s + 1]!);
console.log("       " + Visual.padEnd("morning", 15) + Visual.padEnd("midday", 15) + "evening");
for (let d = 0; d < DAYS.length; d++) {
  let line = "  " + Visual.padEnd(DAYS[d]!, 5);
  for (let part = 0; part < 3; part++) line += Visual.padEnd(cellText(d * 3 + part), 15);
  console.log(line.trimEnd());
}
console.log("");
console.log("Shifts per person (asked for in brackets; ~ marks a disliked shift they got):");
fillWorks(rota);
for (let p = 0; p < PEOPLE; p++) {
  let count = 0;
  let disliked = 0;
  for (let s = 0; s < SHIFTS; s++)
    if (works[p * SHIFTS + s] === 1) {
      count++;
      disliked += dislike[p * SHIFTS + s]!;
    }
  console.log(
    "  " +
      Visual.padEnd(STAFF[p]!.name, 6) +
      Visual.padEnd(Visual.bar(count, 7, 7), 8) +
      String(count) +
      " (" +
      String(STAFF[p]!.wants) +
      ")" +
      (disliked > 0 ? " " + "~".repeat(disliked) : ""),
  );
}
console.log("");
console.log("You could use this for any 'fill slots with people or things under rules' problem:");
console.log("- nurse, call-centre or shop rotas");
console.log("- school or university timetables (classes, rooms, teachers)");
console.log("- booking meeting rooms or sports pitches for a whole league");
console.log("- assigning volunteers to tasks at an event");
console.log("- planning which machine runs which job in which hour");

// ---------------------------------------------------------------------------
// Pictures (only with --html or --svg)
// ---------------------------------------------------------------------------

// The picture is 400 units wide; its text is sized to read at 12 px or more on a phone.
const PICTURE_W = 400;
const FONT = String(Visual.legibleFontSize(PICTURE_W));

function rotaSvg(): { readonly width: number; readonly height: number; readonly body: string } {
  const width = PICTURE_W;
  const left = 40;
  const top = 26;
  const colW = (width - left) / 3;
  const rowH = 40;
  let s = "";
  for (let part = 0; part < 3; part++)
    s +=
      '<text class="t2" font-size="' +
      FONT +
      '" x="' +
      Visual.n1(left + part * colW + 6) +
      '" y="16">' +
      PARTS[part]! +
      "</text>";
  s += "\n";
  for (let d = 0; d < DAYS.length; d++) {
    const y = top + d * rowH;
    s +=
      '<text class="t" font-size="' +
      FONT +
      '" x="0" y="' +
      String(y + 25) +
      '">' +
      DAYS[d]! +
      "</text>\n";
    for (let part = 0; part < 3; part++) {
      const sh = d * 3 + part;
      const x = left + part * colW;
      s +=
        "<g><title>" +
        Visual.esc(shiftName(sh) + ": " + cellText(sh)) +
        '</title><rect class="soft" x="' +
        Visual.n1(x + 1) +
        '" y="' +
        String(y + 1) +
        '" width="' +
        Visual.n1(colW - 2) +
        '" height="' +
        String(rowH - 2) +
        '" rx="4" opacity="0.6"/>' +
        '<text class="t" font-size="' +
        FONT +
        '" x="' +
        Visual.n1(x + 8) +
        '" y="' +
        String(y + 25) +
        '">' +
        Visual.esc(cellText(sh)) +
        "</text></g>\n";
    }
  }
  s +=
    '<text class="t2" font-size="' +
    FONT +
    '" x="0" y="' +
    String(top + DAYS.length * rowH + 16) +
    '">* has keys</text>\n';
  return { width, height: top + DAYS.length * rowH + 24, body: s };
}

const chartOpts = (yLabel: string, unit: string): Visual.ChartOptions => ({
  width: PICTURE_W,
  height: 220,
  fontSize: Visual.legibleFontSize(PICTURE_W),
  xLabel: "round",
  yLabel,
  tip: (p) => "round " + String(p.x) + ": " + String(p.y) + " " + unit,
});
const table = rotaSvg();
// Plot broken rules up to a little after they first reach zero, where the story is.
let zeroAt = -1;
for (const p of brokenByRound)
  if (p.y === 0) {
    zeroAt = p.x;
    break;
  }
const brokenEarly = brokenByRound.filter((p) => zeroAt < 0 || p.x <= zeroAt + 10);
const brokenChart = Visual.stepChart(
  brokenEarly,
  chartOpts("broken must-rules", "broken must-rules"),
);
const svg = Visual.svgFile(
  PICTURE_W,
  table.height + 230,
  table.body +
    '<g transform="translate(0 ' +
    String(table.height + 10) +
    ')">' +
    brokenChart +
    "</g>\n",
);
let people = "";
fillWorks(rota);
for (let p = 0; p < PEOPLE; p++) {
  const got: string[] = [];
  for (let s = 0; s < SHIFTS; s++)
    if (works[p * SHIFTS + s] === 1)
      got.push(shiftName(s) + (dislike[p * SHIFTS + s] === 1 ? " (disliked)" : ""));
  people +=
    "<tr><td>" +
    Visual.esc(who(p)) +
    '</td><td class="num">' +
    String(got.length) +
    '</td><td class="num">' +
    String(STAFF[p]!.wants) +
    "</td><td>" +
    Visual.esc(got.join(", ")) +
    "</td></tr>\n";
}
const html = Visual.htmlPage(
  "Cafe rota: the week the search wrote",
  "<h1>A week of shifts for a small cafe</h1>\n" +
    "<p>" +
    String(PEOPLE) +
    " staff, " +
    String(SHIFTS) +
    " shifts, 2 people each. There are " +
    Visual.esc(Visual.groupDigits(Visual.power(pairs, SHIFTS))) +
    " possible rotas. The search scored " +
    Visual.esc(Visual.groupDigits(BigInt(out.evaluations))) +
    " of them and returned one that breaks " +
    (broken(rota) === 0 ? "none of the must-rules" : String(broken(rota)) + " must-rules") +
    " and misses wishes by " +
    String(unhappiness(rota)) +
    (unhappiness(rota) === 1 ? " point" : " points") +
    ".</p>\n" +
    "<h2>The rota</h2>\n<figure>" +
    Visual.svgInline(table.width, table.height, "The week's rota", table.body) +
    "</figure>\n" +
    '<div class="cols">\n<figure>' +
    Visual.svgInline(400, 220, "Broken must-rules by round", brokenChart) +
    "<figcaption>Broken must-rules in the best rota so far" +
    (zeroAt >= 0 ? ", down to zero in round " + String(zeroAt) : "") +
    ". It must reach zero for the rota to be usable.</figcaption></figure>\n<figure>" +
    Visual.svgInline(
      400,
      220,
      "Unmet wishes by round",
      Visual.stepChart(wishesByRound, chartOpts("unmet wishes (points)", "points")),
    ) +
    "<figcaption>Then, among usable rotas: points of unmet wishes (3 per shift more or fewer than asked, 1 per disliked shift, 2 per gap day).</figcaption></figure>\n</div>\n" +
    '<h2>Per person</h2>\n<div class="scroll"><table>' +
    '<tr><th>person</th><th class="num">shifts</th><th class="num">asked</th><th>which</th></tr>\n' +
    people +
    "</table></div>\n" +
    '<p class="note">Made by examples/stories/shifts.ts with the genetic library. Seed 14.</p>\n',
);
await Visual.savePictures(html, svg);
console.log(F.line(fp));
