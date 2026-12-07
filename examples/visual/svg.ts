// Tiny, dependency-free helpers the story examples share: counting how many
// answers a problem has, terminal bars, and self-contained SVG/HTML pictures
// (inline styles, no fonts or scripts from the network, light and dark
// themes). Not part of the library; copy whatever you like.
import { writeFile } from "node:fs/promises";

// ---------------------------------------------------------------------------
// Big counts
// ---------------------------------------------------------------------------

/** 1234567n -> "1,234,567". */
export function groupDigits(n: bigint): string {
  const s = n.toString();
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ",";
    out += s.charAt(i);
  }
  return out;
}

/** base^exponent for whole numbers, without floating point. */
export function power(base: bigint, exponent: number): bigint {
  let r = 1n;
  for (let i = 0; i < exponent; i++) r *= base;
  return r;
}

/** n! as a whole number. */
export function factorial(n: number): bigint {
  let r = 1n;
  for (let i = 2; i <= n; i++) r *= BigInt(i);
  return r;
}

const SECONDS_PER_YEAR = 31_557_600n; // 365.25 days
const UNIVERSE_YEARS = 13_800_000_000n;

/**
 * Lines that explain why checking every possibility is hopeless: the count,
 * its number of digits, and how long a computer checking a billion a second
 * would need.
 */
export function hopeless(count: bigint, what: string): readonly string[] {
  const digits = count.toString().length;
  const years = count / (1_000_000_000n * SECONDS_PER_YEAR);
  const lines = [
    "Possible " + what + ": " + groupDigits(count) + " (a " + String(digits) + "-digit number).",
  ];
  if (years < 1n) {
    lines.push("A computer checking a billion a second would get through them in under a year.");
  } else if (years < UNIVERSE_YEARS) {
    lines.push(
      "A computer checking a billion a second would need " +
        groupDigits(years) +
        " years to try them all.",
    );
  } else {
    lines.push(
      "A computer checking a billion a second would need " +
        groupDigits(years / UNIVERSE_YEARS) +
        " times the age of the universe to try them all.",
    );
  }
  return lines;
}

/** "It looked at 1,000 of them: about one in every 5,000." */
export function lookedAt(count: bigint, tried: number): string {
  return (
    "It looked at " +
    groupDigits(BigInt(tried)) +
    " of them: about one in every " +
    groupDigits(count / BigInt(tried)) +
    "."
  );
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

/** A bar of `width` cells for value/max, e.g. "#####....."; any value above 0 fills at least one cell. */
export function bar(value: number, max: number, width: number): string {
  const filled = max <= 0 || value <= 0 ? 0 : Math.max(1, Math.round((value / max) * width));
  let s = "";
  for (let i = 0; i < width; i++) s += i < filled ? "#" : ".";
  return s;
}

/** Pad on the right to `width` characters. */
export function padEnd(s: string, width: number): string {
  let out = s;
  while (out.length < width) out += " ";
  return out;
}

/** Pad on the left to `width` characters. */
export function padStart(s: string, width: number): string {
  let out = s;
  while (out.length < width) out = " " + out;
  return out;
}

/** x rounded to one decimal, as text ("12.3", "4"). */
export function oneDecimal(x: number): string {
  return String(Math.round(x * 10) / 10);
}

// ---------------------------------------------------------------------------
// Picture files, written only when asked: --html <path> and/or --svg <path>
// ---------------------------------------------------------------------------

/** The value after `--name` on the command line, if present. */
export function flag(name: string): string | undefined {
  const argv = process.argv;
  for (let i = 0; i < argv.length - 1; i++) if (argv[i] === "--" + name) return argv[i + 1];
  return undefined;
}

/**
 * Writes the page to `--html <path>` and the picture to `--svg <path>` when
 * those flags are given, and says so on stderr (stdout stays the same with or
 * without flags). `--svg-light <path>` and `--svg-dark <path>` write the
 * picture with a fixed theme, for docs (see `themed`). Returns how many files
 * it wrote.
 */
export async function savePictures(html: string, svg: string): Promise<number> {
  let written = 0;
  for (const theme of ["light", "dark"] as const) {
    const path = flag("svg-" + theme);
    if (path !== undefined) {
      await writeFile(path, themed(svg, theme));
      process.stderr.write("wrote " + path + "\n");
      written++;
    }
  }
  const htmlPath = flag("html");
  if (htmlPath !== undefined) {
    await writeFile(htmlPath, html);
    process.stderr.write("wrote " + htmlPath + "\n");
    written++;
  }
  const svgPath = flag("svg");
  if (svgPath !== undefined) {
    await writeFile(svgPath, svg);
    process.stderr.write("wrote " + svgPath + "\n");
    written++;
  }
  return written;
}

// ---------------------------------------------------------------------------
// SVG and HTML
// ---------------------------------------------------------------------------

/** Escape text for HTML and SVG. */
export function esc(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i);
    if (c === "&") out += "&amp;";
    else if (c === "<") out += "&lt;";
    else if (c === ">") out += "&gt;";
    else if (c === '"') out += "&quot;";
    else out += c;
  }
  return out;
}

/** A coordinate with at most one decimal, so files stay small and stable. */
export function n1(x: number): string {
  return String(Math.round(x * 10) / 10);
}

// Colours: a validated categorical palette (slot 1 blue, slot 2 orange),
// stepped separately for the light and the dark surface.
const LIGHT =
  "--surface:#ffffff;--text:#191919;--text-2:#666666;--grid:#e3e3e3;--muted:#c4c4c4;" +
  "--s1:#257de0;--s2:#f47230;--s1-soft:#cce3fd;";
const DARK =
  "--surface:#191919;--text:#efefef;--text-2:#9c9c9c;--grid:#383838;--muted:#5a5a5a;" +
  "--s1:#338ced;--s2:#e76624;--s1-soft:#0e3d7e;";

/** Classes the pictures use; shared by the HTML page and the standalone SVG. */
const MARKS =
  ".t{fill:var(--text)}.t2{fill:var(--text-2)}" +
  ".grid{stroke:var(--grid);stroke-width:1}" +
  ".axis{stroke:var(--text-2);stroke-width:1}" +
  ".line{fill:none;stroke:var(--s1);stroke-width:2;stroke-linejoin:round}" +
  ".route{fill:none;stroke:var(--s1);stroke-width:0.6;stroke-linejoin:round}" +
  ".dot{fill:var(--s1)}.dot2{fill:var(--s2)}.spot{fill:var(--text-2)}" +
  ".s1{fill:var(--s1)}.s2{fill:var(--s2)}.muted{fill:var(--muted)}.soft{fill:var(--s1-soft)}" +
  ".hit{fill:transparent}.hit:hover+.dot,.hit:hover{stroke:var(--text);stroke-width:1}" +
  "text{font-family:system-ui,-apple-system,'Segoe UI',sans-serif}";

/**
 * A standalone SVG file that follows the viewer's light or dark theme. Docs
 * embed the fixed-theme copies (`themed`) instead: an `<img>` SVG follows the
 * OS theme, not the page's, so GitHub's `<picture>` pattern picks one per theme.
 */
export function svgFile(width: number, height: number, body: string): string {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
    String(width) +
    " " +
    String(height) +
    '" width="' +
    String(width) +
    '" height="' +
    String(height) +
    '">\n<style>:root{' +
    LIGHT +
    "}@media (prefers-color-scheme:dark){:root{" +
    DARK +
    "}}.bg{fill:var(--surface)}" +
    MARKS +
    '</style>\n<rect class="bg" width="100%" height="100%"/>\n' +
    body +
    "</svg>\n"
  );
}

/** The light-only or dark-only version of an `svgFile` result. */
export function themed(svg: string, theme: "light" | "dark"): string {
  const auto = ":root{" + LIGHT + "}@media (prefers-color-scheme:dark){:root{" + DARK + "}}";
  const at = svg.indexOf(auto);
  if (at < 0) throw new Error("themed: not an svgFile result");
  const fixed = ":root{" + (theme === "light" ? LIGHT : DARK) + "}";
  return svg.slice(0, at) + fixed + svg.slice(at + auto.length);
}

/**
 * The narrowest column a picture is shown in, in CSS px: a 375 px phone less
 * 16 px of margin on each side (GitHub's README, and `htmlPage`).
 */
export const PHONE_COLUMN = 343;

/**
 * The smallest font size, in viewBox units, that still renders at 12 CSS px
 * or more when a picture `width` units wide is shrunk to `PHONE_COLUMN`.
 * Pictures at most `PHONE_COLUMN` wide are never shrunk, so 12 is enough.
 */
export function legibleFontSize(width: number): number {
  return Math.ceil((12 * Math.max(width, PHONE_COLUMN)) / PHONE_COLUMN);
}

/**
 * An inline SVG for the HTML page: shrinks with the page, but never grows past
 * its viewBox width, so its labels stay no larger than the page's text.
 */
export function svgInline(width: number, height: number, label: string, body: string): string {
  return (
    '<svg viewBox="0 0 ' +
    String(width) +
    " " +
    String(height) +
    '" style="max-width:' +
    String(width) +
    'px" role="img" aria-label="' +
    esc(label) +
    '">\n' +
    body +
    "</svg>\n"
  );
}

/** A self-contained HTML page (no network) that follows the viewer's light or dark theme. */
export function htmlPage(title: string, body: string): string {
  return (
    '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    "<title>" +
    esc(title) +
    "</title>\n<style>\n:root{color-scheme:light;" +
    LIGHT +
    "}\n@media (prefers-color-scheme:dark){:root{color-scheme:dark;" +
    DARK +
    "}}\n" +
    "body{margin:0;background:var(--surface);color:var(--text);" +
    "font:16px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif}\n" +
    "main{max-width:960px;margin:0 auto;padding:16px}\n" +
    "h1{font-size:1.5rem;line-height:1.25;margin:8px 0}h2{font-size:1.15rem;margin:28px 0 4px}\n" +
    "p,li{max-width:68ch;overflow-wrap:anywhere}.note{color:var(--text-2);font-size:.875rem}\n" +
    "figure{margin:12px 0}figcaption{color:var(--text-2);font-size:.875rem}\n" +
    "svg{display:block;width:100%;height:auto;max-width:560px}\n" +
    ".cols{display:grid;gap:16px;grid-template-columns:1fr}\n" +
    "@media (min-width:720px){.cols{grid-template-columns:1fr 1fr}}\n" +
    "table{border-collapse:collapse;font-size:.875rem;width:100%}\n" +
    "th,td{text-align:left;padding:4px 8px;border-bottom:1px solid var(--grid);vertical-align:top}\n" +
    "td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}\n" +
    ".scroll{overflow-x:auto}\n" +
    MARKS +
    "\n</style>\n</head>\n<body>\n<main>\n" +
    body +
    "</main>\n</body>\n</html>\n"
  );
}

/** A point of a chart. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Options of `stepChart`. */
export interface ChartOptions {
  /** Viewbox size. */
  readonly width: number;
  readonly height: number;
  /**
   * Font size of the labels, in viewBox units; default 13. Pass
   * `legibleFontSize(w)` for the width `w` of the picture the chart is drawn
   * in, so labels stay at least 12 px on a phone.
   */
  readonly fontSize?: number | undefined;
  readonly xLabel: string;
  readonly yLabel: string;
  /** Hover text of a marked point. */
  readonly tip: (p: Point) => string;
}

/** 1, 2 or 5 times a power of ten, so that about `count` ticks cover `span`. */
function niceStep(span: number, count: number): number {
  const raw = span / count;
  if (!(raw > 0)) return 1;
  let p = 1;
  while (p * 10 <= raw) p *= 10;
  while (p > raw) p /= 10;
  if (p * 5 <= raw) return p * 5;
  if (p * 2 <= raw) return p * 2;
  return p;
}

/** A tick label without floating-point noise. */
function tickLabel(v: number): string {
  const r = Math.round(v * 1000) / 1000;
  return Math.abs(r) >= 10_000 ? groupDigits(BigInt(Math.round(r))) : String(r);
}

/**
 * A step chart of "best so far" against the round: the line stays flat until
 * a better answer is found. `points` must be sorted by x; points where y
 * changes get a dot with a hover tip.
 */
export function stepChart(points: readonly Point[], o: ChartOptions): string {
  const left = 64;
  const right = 16;
  const top = 12;
  const bottom = 44;
  const w = o.width - left - right;
  const h = o.height - top - bottom;
  const fontSize = o.fontSize ?? 13;
  const label = '<text class="t2" font-size="' + String(fontSize) + '" text-anchor=';
  let x0 = points.length > 0 ? points[0]!.x : 0;
  let x1 = x0;
  let y0 = points.length > 0 ? points[0]!.y : 0;
  let y1 = y0;
  for (const p of points) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  const lo = y0;
  const hi = y1;
  // About 4 y ticks, fewer if their labels would sit closer than 1.75 lines.
  let ys = 1;
  for (let count = 4; count >= 1; count--) {
    ys = niceStep(hi - lo > 0 ? hi - lo : 1, count);
    y0 = Math.floor(lo / ys) * ys;
    y1 = Math.ceil(hi / ys) * ys;
    if (y1 === y0) y1 = y0 + ys;
    if ((h * ys) / (y1 - y0) >= 1.75 * fontSize) break;
  }
  if (x1 === x0) x1 = x0 + 1;
  const xs = niceStep(x1 - x0, 5);
  const sx = (x: number): number => left + ((x - x0) / (x1 - x0)) * w;
  const sy = (y: number): number => top + h - ((y - y0) / (y1 - y0)) * h;

  let s = "";
  for (let v = y0; v <= y1 + ys / 2; v += ys) {
    const y = n1(sy(v));
    s +=
      '<line class="grid" x1="' +
      String(left) +
      '" x2="' +
      n1(left + w) +
      '" y1="' +
      y +
      '" y2="' +
      y +
      '"/>' +
      label +
      '"end" x="' +
      String(left - 6) +
      '" y="' +
      y +
      '" dy="4">' +
      esc(tickLabel(v)) +
      "</text>\n";
  }
  for (let v = Math.ceil(x0 / xs) * xs; v <= x1; v += xs) {
    const x = n1(sx(v));
    s +=
      '<line class="axis" x1="' +
      x +
      '" x2="' +
      x +
      '" y1="' +
      n1(top + h) +
      '" y2="' +
      n1(top + h + 4) +
      '"/>' +
      label +
      '"middle" x="' +
      x +
      '" y="' +
      n1(top + h + 18) +
      '">' +
      esc(tickLabel(v)) +
      "</text>\n";
  }
  s +=
    '<line class="axis" x1="' +
    String(left) +
    '" x2="' +
    n1(left + w) +
    '" y1="' +
    n1(top + h) +
    '" y2="' +
    n1(top + h) +
    '"/>\n' +
    label +
    '"middle" x="' +
    n1(left + w / 2) +
    '" y="' +
    String(o.height - 4) +
    '">' +
    esc(o.xLabel) +
    "</text>\n" +
    label +
    '"middle" transform="translate(14 ' +
    n1(top + h / 2) +
    ') rotate(-90)">' +
    esc(o.yLabel) +
    "</text>\n";

  let path = "";
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    if (i === 0) path += "M" + n1(sx(p.x)) + " " + n1(sy(p.y));
    else path += "H" + n1(sx(p.x)) + "V" + n1(sy(p.y));
  }
  s += '<path class="line" d="' + path + '"/>\n';
  // Every change gets an invisible hover target; only the start and the end get a dot.
  const marked: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const ends = i === 0 || i === points.length - 1;
    if (ends || points[i]!.y !== points[i - 1]!.y) marked.push(i);
  }
  for (let m = 0; m < marked.length; m++) {
    const i = marked[m]!;
    const p = points[i]!;
    const ends = i === 0 || i === points.length - 1;
    const x = sx(p.x);
    const y = sy(p.y);
    // A target never covers its neighbour's: radius 8, or half the gap to the nearest one.
    let r = 8;
    for (const k of [m - 1, m + 1]) {
      if (k < 0 || k >= marked.length) continue;
      const q = points[marked[k]!]!;
      const dx = sx(q.x) - x;
      const dy = sy(q.y) - y;
      const gap = Math.sqrt(dx * dx + dy * dy);
      if (gap / 2 < r) r = Math.floor(gap * 5) / 10;
    }
    const cx = n1(x);
    const cy = n1(y);
    s +=
      "<g>" +
      (r > 0
        ? '<circle class="hit" r="' +
          String(r) +
          '" cx="' +
          cx +
          '" cy="' +
          cy +
          '"><title>' +
          esc(o.tip(p)) +
          "</title></circle>"
        : "") +
      (ends
        ? '<circle class="dot" r="4" cx="' + cx + '" cy="' + cy + '" pointer-events="none"/>'
        : "") +
      "</g>\n";
  }
  return s;
}
