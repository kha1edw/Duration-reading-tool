import { test } from "node:test";
import assert from "node:assert/strict";
import { hms, toCsv, toHtml, toJson, summaryLines } from "./report.js";
import type { CourseResult } from "./types.js";

/** A small course result exercising bunny / none / drmx / error rows,
 * a section title containing a comma, and a lesson title containing a quote. */
function fixture(): CourseResult {
  return {
    courseUrl: "https://site.com/courses/trading/",
    slug: "trading",
    title: "دورة التداول",
    sections: [
      {
        idx: 1,
        title: "مقدمة",
        videos: 1,
        seconds: 5224,
        lessons: [{ url: "u1", title: "مقدمة", seconds: 5224, type: "bunny" }],
      },
      {
        idx: 2,
        title: "خيارات, وأسهم",
        videos: 1,
        seconds: 1238,
        lessons: [
          { url: "u2", title: "بلا", seconds: 0, type: "none" },
          { url: "u3", title: 'قال "ابدأ"', seconds: 1238, type: "drmx" },
          { url: "u4", title: "فاشل", seconds: null, type: "error", error: "boom" },
        ],
      },
    ],
    totals: { sections: 2, lessons: 4, videos: 2, seconds: 6462 },
    failed: ["u4"],
    unknown: [],
    startedAt: "2026-01-01T00:00:00.000Z",
    finishedAt: "2026-01-01T00:01:00.000Z",
  };
}

test("hms: spec cases and h:mm:ss / m:ss switch", () => {
  const cases: [number | null | undefined, string][] = [
    [null, "0:00"],
    [undefined, "0:00"],
    [0, "0:00"],
    [59, "0:59"],
    [60, "1:00"],
    [61, "1:01"],
    [3599, "59:59"],
    [3600, "1:00:00"],
    [3661, "1:01:01"],
    [3999, "1:06:39"],
    [5224, "1:27:04"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(hms(input), expected, `hms(${String(input)})`);
  }
});

test("hms: round half-to-even like Python round()", () => {
  assert.equal(hms(0.4), "0:00");
  assert.equal(hms(0.5), "0:00"); // 0 is even
  assert.equal(hms(0.6), "0:01");
  assert.equal(hms(1.5), "0:02"); // 1 is odd -> 2
  assert.equal(hms(2.5), "0:02"); // 2 is even -> 2
  assert.equal(hms(59.5), "1:00"); // 59 is odd -> 60
});

test("toCsv: exact bytes (BOM, CRLF, quoting, blank row, total row)", () => {
  const expected =
    "﻿القسم,#,عنوان الدرس,المدة,ثوانٍ,النوع\r\n1. مقدمة,1,مقدمة,1:27:04,5224,bunny\r\n\"2. خيارات, وأسهم\",1,بلا,بلا فيديو,0,none\r\n\"2. خيارات, وأسهم\",2,\"قال \"\"ابدأ\"\"\",20:38,1238,drmx\r\n\"2. خيارات, وأسهم\",3,فاشل,خطأ,0,error\r\n\r\nالإجمالي,,,1:47:42,6462,1.8 ساعة\r\n";
  assert.equal(toCsv(fixture()), expected);
});

test("toCsv: BOM and CRLF framing", () => {
  const csv = toCsv(fixture());
  assert.ok(csv.startsWith("﻿"), "starts with UTF-8 BOM");
  assert.ok(csv.endsWith("\r\n"), "ends with CRLF");
  // No lone LF outside a CRLF pair.
  assert.equal(csv.replace(/\r\n/g, "").includes("\n"), false);
  // header + 4 lesson rows + blank + total = 7 CRLF-terminated records, so
  // splitting on CRLF yields those 7 plus a trailing "" after the final CRLF.
  const records = csv.slice(1).split("\r\n");
  assert.equal(records.length, 8);
  assert.equal(records.at(-1), "");
  assert.equal(records[0], "القسم,#,عنوان الدرس,المدة,ثوانٍ,النوع");
  assert.equal(records[5], ""); // blank separator row
  assert.equal(records[6], "الإجمالي,,,1:47:42,6462,1.8 ساعة");
});

test("toCsv: empty course still writes header + blank + total", () => {
  const empty: CourseResult = {
    courseUrl: "https://x/courses/c/",
    slug: "c",
    title: null,
    sections: [],
    totals: { sections: 0, lessons: 0, videos: 0, seconds: 0 },
    failed: [],
    unknown: [],
    startedAt: "t0",
    finishedAt: "t1",
  };
  assert.equal(
    toCsv(empty),
    "﻿القسم,#,عنوان الدرس,المدة,ثوانٍ,النوع\r\n\r\nالإجمالي,,,0:00,0,0.0 ساعة\r\n",
  );
});

test("toHtml: structure, badges, totals and escaping", () => {
  const html = toHtml(fixture());
  assert.ok(html.startsWith("<!doctype html><html lang=ar dir=rtl><meta charset=utf-8>"));
  assert.ok(html.endsWith("</html>"));
  assert.ok(html.includes("<title>trading</title>"));
  assert.ok(html.includes("<h1>trading</h1>"));
  assert.ok(
    html.includes(
      "<div class=total>4 درساً · 2 فيديو · المدة الكلية <b>1:47:42</b> (1.8 ساعة)</div>",
    ),
  );
  // section 1 badge + countable duration cell
  assert.ok(html.includes("<h2>1. مقدمة <span class=badge>1 درس · 1:27:04</span></h2>"));
  assert.ok(html.includes("<td class=d>1:27:04</td>"));
  // section 2 badge uses precomputed section seconds, not a re-sum
  assert.ok(html.includes("<span class=badge>3 درس · 20:38</span>"));
  // non-countable rows (none, error) render an em dash
  assert.ok(html.includes("<td class=d>—</td>"));
  // quote in a lesson title is HTML-escaped
  assert.ok(html.includes("<td>قال &quot;ابدأ&quot;</td>"));
});

test("toHtml: <title> is raw but <h1> and section titles are escaped", () => {
  const r: CourseResult = {
    courseUrl: "https://x/courses/c/",
    slug: "a&b",
    title: null,
    sections: [{ idx: 1, title: "<b>خطر</b>", videos: 0, seconds: 0, lessons: [] }],
    totals: { sections: 1, lessons: 0, videos: 0, seconds: 0 },
    failed: [],
    unknown: [],
    startedAt: "t0",
    finishedAt: "t1",
  };
  const html = toHtml(r);
  assert.ok(html.includes("<title>a&b</title>"), "title raw");
  assert.ok(html.includes("<h1>a&amp;b</h1>"), "h1 escaped");
  assert.ok(html.includes("<h2>1. &lt;b&gt;خطر&lt;/b&gt; "), "section title escaped");
});

test("toJson: round-trips the course result", () => {
  const r = fixture();
  const parsed = JSON.parse(toJson(r)) as CourseResult;
  assert.deepEqual(parsed, r);
  assert.ok(toJson(r).includes("\n"), "pretty-printed");
});

test("summaryLines: per-section lines, separator, total", () => {
  assert.deepEqual(summaryLines(fixture()), [
    "  [1:27:04] القسم 1: مقدمة (1/1 فيديو)",
    "  [20:38] القسم 2: خيارات, وأسهم (1/3 فيديو)",
    "============================================================",
    "الإجمالي: 4 درساً · 2 فيديو · المدة الكلية = 1:47:42 (1.8 ساعة)",
  ]);
});

/** A one-lesson course result whose grand total is `seconds`. */
function withTotal(seconds: number): CourseResult {
  return {
    courseUrl: "https://x/courses/c/",
    slug: "c",
    title: null,
    sections: [
      { idx: 1, title: "قسم", videos: 1, seconds, lessons: [{ url: "u", title: "درس", seconds, type: "bunny" }] },
    ],
    totals: { sections: 1, lessons: 1, videos: 1, seconds },
    failed: [],
    unknown: [],
    startedAt: "t0",
    finishedAt: "t1",
  };
}

test("hours display rounds exact ties half-to-even like Python's '%.1f'", () => {
  // seconds → Python '%.1f' % (seconds / 3600)
  const cases: [number, string][] = [
    [900, "0.2"], // 0.25 h: toFixed would say 0.3
    [4500, "1.2"], // 1.25 h
    [8100, "2.2"], // 2.25 h
    [2700, "0.8"], // 0.75 h (tie, rounds to even 8)
    [6300, "1.8"], // 1.75 h
    [540, "0.1"],
    [33, "0.0"],
    [6462, "1.8"],
    [314004, "87.2"],
    [314100, "87.2"], // 87.25 h
  ];
  for (const [seconds, hours] of cases) {
    const r = withTotal(seconds);
    assert.ok(toCsv(r).endsWith(`\r\nالإجمالي,,,${hms(seconds)},${seconds},${hours} ساعة\r\n`), `csv ${seconds}`);
    assert.ok(toHtml(r).includes(`(${hours} ساعة)</div>`), `html ${seconds}`);
    assert.ok(summaryLines(r).at(-1)?.endsWith(`(${hours} ساعة)`), `summary ${seconds}`);
  }
});

test("non-finite totals render as zero instead of NaN", () => {
  const r = withTotal(Number.NaN);
  assert.ok(toCsv(r).endsWith("\r\nالإجمالي,,,0:00,0,0.0 ساعة\r\n"));
  assert.ok(toCsv(r).includes("1. قسم,1,درس,بلا فيديو,0,bunny\r\n"));
  assert.ok(toHtml(r).includes("<b>0:00</b> (0.0 ساعة)"));
});
