// Report rendering: CSV / HTML / JSON / console summary.
// Faithful port of the CSV + HTML writing in course_duration.py main(),
// plus the console summary. Consumes a pre-computed CourseResult (section
// sums, video counts and totals are already filled in by the analyzer).

import type { CourseResult, LessonResult, SectionResult } from "./types.js";

// ---------------------------------------------------------------- helpers

/**
 * Round half-to-even, matching Python 3's built-in round() for the
 * non-negative values used here (durations).
 */
function pyRound(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  // exactly .5 -> round to the even neighbour
  return floor % 2 === 0 ? floor : floor + 1;
}

/**
 * Format with one decimal like Python's '%.1f', which rounds the exact binary
 * value half-to-even. The only one-decimal ties a double can represent exactly
 * are odd multiples of 0.25 (e.g. 1.25 h = 4500 s): there toFixed would round up
 * ('1.3') where Python prints '1.2'. Non-finite input renders as 0.0.
 */
function fixed1(n: number): string {
  const x = Number.isFinite(n) ? n : 0;
  const quarters = x * 4; // exact: scaling by a power of two never rounds
  if (Number.isInteger(quarters) && Math.abs(quarters % 2) === 1) {
    const tenths = Math.floor(x * 10); // exact for these values (…2.5 / …7.5)
    const rounded = tenths % 2 === 0 ? tenths : tenths + 1;
    return (rounded / 10).toFixed(1);
  }
  return x.toFixed(1);
}

/** Whether a lesson counts as a timed video (truthy seconds, not none/error). */
function isCountableVideo(l: LessonResult): boolean {
  return !!l.seconds && l.type !== "none" && l.type !== "error";
}

/** HTML-escape a string the way Python's html.escape(quote=True) does. */
function htmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/** RFC 4180 field quoting, matching Python csv QUOTE_MINIMAL. */
function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return '"' + value.replace(/"/g, '""') + '"';
  }
  return value;
}

/** Join one CSV record and terminate it with CRLF (empty array -> bare CRLF). */
function csvRow(fields: Array<string | number>): string {
  return fields.map((f) => csvField(String(f))).join(",") + "\r\n";
}

// ---------------------------------------------------------------- hms

/**
 * Format seconds as h:mm:ss (when hours > 0) or m:ss, matching the old hms().
 * Null/undefined is treated as 0.
 */
export function hms(sec: number | null | undefined): string {
  const s = pyRound(sec || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const x = s % 60;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(x)}` : `${m}:${pad(x)}`;
}

// ---------------------------------------------------------------- CSV

/**
 * Render the course result as CSV, byte-compatible with the old tool:
 * UTF-8 BOM, CRLF line endings, Arabic header, one row per lesson, a blank
 * row, then the grand-total row.
 */
export function toCsv(r: CourseResult): string {
  let out = "﻿";
  out += csvRow(["القسم", "#", "عنوان الدرس", "المدة", "ثوانٍ", "النوع"]);
  for (const sec of r.sections) {
    let i = 0;
    for (const l of sec.lessons) {
      i += 1;
      const countable = isCountableVideo(l);
      const duration = countable
        ? hms(l.seconds)
        : l.type === "error"
          ? "خطأ"
          : "بلا فيديو";
      const seconds = l.seconds ? pyRound(l.seconds) : 0;
      out += csvRow([`${sec.idx}. ${sec.title}`, i, l.title, duration, seconds, l.type]);
    }
  }
  out += csvRow([]); // blank separator row
  out += csvRow([
    "الإجمالي",
    "",
    "",
    hms(r.totals.seconds),
    pyRound(r.totals.seconds),
    `${fixed1(r.totals.seconds / 3600)} ساعة`,
  ]);
  return out;
}

// ---------------------------------------------------------------- HTML

/** Render one section block for the HTML report. */
function renderSection(sec: SectionResult): string {
  let rows = "";
  let i = 0;
  for (const l of sec.lessons) {
    i += 1;
    const duration = isCountableVideo(l) ? hms(l.seconds) : "—";
    rows += `<tr><td class=n>${i}</td><td>${htmlEscape(l.title)}</td><td class=d>${duration}</td></tr>`;
  }
  return (
    `<div class=sec><h2>${sec.idx}. ${htmlEscape(sec.title)} ` +
    `<span class=badge>${sec.lessons.length} درس · ${hms(sec.seconds)}</span></h2>` +
    `<table>${rows}</table></div>`
  );
}

/**
 * Render the course result as the old dark-theme Arabic HTML report
 * (same CSS, structure and strings as course_duration.py).
 */
export function toHtml(r: CourseResult): string {
  const slug = r.slug;
  const blocks = r.sections.map(renderSection).join("");
  return (
    `<!doctype html><html lang=ar dir=rtl><meta charset=utf-8><title>${slug}</title>` +
    `<style>body{font-family:Segoe UI,Tahoma,sans-serif;background:#0f1420;color:#e6e9ef;padding:22px}` +
    `h1{text-align:center}.total{text-align:center;background:#1b2436;max-width:680px;margin:14px auto;padding:14px;border-radius:12px;font-size:19px}` +
    `.total b{color:#4ade80;font-size:25px}.sec{max-width:900px;margin:16px auto;background:#151b28;border:1px solid #232c40;border-radius:12px;padding:10px 16px}` +
    `h2{font-size:16px;border-bottom:1px solid #232c40;padding-bottom:6px}.badge{float:left;font-size:12px;color:#93c5fd;font-weight:normal;background:#1e293b;padding:2px 9px;border-radius:20px}` +
    `table{width:100%;border-collapse:collapse;font-size:14px}td{padding:5px 8px;border-bottom:1px solid #1e2635}.n{color:#64748b;width:34px}.d{text-align:left;color:#fbbf24;width:86px}</style>` +
    `<h1>${htmlEscape(slug)}</h1><div class=total>${r.totals.lessons} درساً · ${r.totals.videos} فيديو · المدة الكلية <b>${hms(r.totals.seconds)}</b> (${fixed1(r.totals.seconds / 3600)} ساعة)</div>${blocks}</html>`
  );
}

// ---------------------------------------------------------------- JSON

/** Serialize the full course result as pretty-printed JSON. */
export function toJson(r: CourseResult): string {
  return JSON.stringify(r, null, 2);
}

// ---------------------------------------------------------------- summary

/**
 * The old console summary: one line per section, a 60-char separator, then
 * the grand-total line.
 */
export function summaryLines(r: CourseResult): string[] {
  const lines: string[] = [];
  for (const sec of r.sections) {
    lines.push(
      `  [${hms(sec.seconds)}] القسم ${sec.idx}: ${sec.title} (${sec.videos}/${sec.lessons.length} فيديو)`,
    );
  }
  lines.push("=".repeat(60));
  lines.push(
    `الإجمالي: ${r.totals.lessons} درساً · ${r.totals.videos} فيديو · المدة الكلية = ${hms(r.totals.seconds)} (${fixed1(r.totals.seconds / 3600)} ساعة)`,
  );
  return lines;
}
