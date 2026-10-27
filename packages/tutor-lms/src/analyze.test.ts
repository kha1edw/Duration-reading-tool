import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchText, hostRewritingFetch, startRangeServer } from "@course-analyzer/video-probe";
import { analyzeCourse, slugFromUrl } from "./analyze.js";
import type { LessonResult } from "./types.js";
import { toCsv, toHtml } from "./report.js";
import {
  buildCourseFiles,
  bunnyRewriteMap,
  COURSE_PATH,
  COURSE_TITLE,
  EXPECTED_SECONDS,
} from "./test-utils/course-fixture.js";

const COOKIE = "wordpress_logged_in_test=opaque-session-token";
const BOM = "﻿";

test("slugFromUrl: decode, reserved-char replacement, cap, fallback", () => {
  assert.equal(slugFromUrl("https://site.com/courses/financialmarketcourse/"), "financialmarketcourse");
  assert.equal(slugFromUrl("https://site.com/courses/%D8%AF%D9%88%D8%B1%D8%A9/"), "دورة");
  assert.equal(slugFromUrl("https://site.com/courses/a:b*c/"), "a_b_c");
  assert.equal(slugFromUrl("/"), "course"); // empty last segment -> 'course'
  assert.equal(slugFromUrl("https://site.com/courses/" + "x".repeat(80) + "/").length, 60);
});

test("slugFromUrl: query strings and fragments never reach the slug", () => {
  assert.equal(slugFromUrl("https://site.com/courses/abc/?utm_source=telegram"), "abc");
  assert.equal(slugFromUrl("https://site.com/courses/abc?x=1"), "abc");
  assert.equal(slugFromUrl("https://site.com/courses/abc/#curriculum"), "abc");
  assert.equal(slugFromUrl("https://site.com/courses/abc/?tab=curriculum#top"), "abc");
  assert.equal(slugFromUrl("courses/abc/?x=1"), "abc"); // not an absolute URL: still path-only
});

function pathOf(rawUrl: string): string {
  return new URL(rawUrl, "http://x").pathname;
}

test("analyzeCourse + report: end-to-end over a local server", async () => {
  const server = await startRangeServer(buildCourseFiles(), "range");
  try {
    const fetchImpl = hostRewritingFetch(bunnyRewriteMap(server.url));
    const progress: Array<[number, number]> = [];
    const result = await analyzeCourse({
      courseUrl: `${server.url}${COURSE_PATH}`,
      // Cookie-carrying lesson/course transport. retries:1 so a 500 surfaces to
      // the analyzer's own retry rounds instead of being absorbed by fetchText.
      fetchHtml: (u) => fetchText(u, { retries: 1, headers: { Cookie: COOKIE } }),
      http: { fetchImpl },
      hostCache: new Map<string, string>(),
      onProgress: (done, total) => progress.push([done, total]),
    });

    // ----- per-lesson durations and types -----
    const byUrl = new Map<string, LessonResult>(result.sections.flatMap((s) => s.lessons).map((l) => [l.url, l]));
    const lesson = (n: number): LessonResult => {
      const l = byUrl.get(`${server.url}${COURSE_PATH}lesson/l${n}/`);
      if (!l) throw new Error(`missing lesson l${n}`);
      return l;
    };
    const near = (a: number | null, b: number): boolean => a !== null && Math.abs(a - b) < 0.1;

    assert.ok(near(lesson(1).seconds, EXPECTED_SECONDS.l1 ?? 7));
    assert.equal(lesson(1).type, "bunny");
    assert.ok(near(lesson(2).seconds, EXPECTED_SECONDS.l2 ?? 9));
    assert.equal(lesson(2).type, "drmx");
    assert.ok(near(lesson(3).seconds, EXPECTED_SECONDS.l3 ?? 5));
    assert.equal(lesson(3).type, "drmx");
    assert.ok(near(lesson(4).seconds, EXPECTED_SECONDS.l4 ?? 4));
    assert.equal(lesson(4).type, "mp4");
    assert.equal(lesson(5).seconds, 0);
    assert.equal(lesson(5).type, "none"); // text lesson despite Plyr assets + GTM iframe on the page
    assert.ok(near(lesson(6).seconds, EXPECTED_SECONDS.l6 ?? 8)); // succeeded after two 500s
    assert.equal(lesson(6).type, "mp4");

    // ----- titles: lesson names, never the course title shown in Tutor's top bar -----
    assert.equal(result.title, COURSE_TITLE);
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6].map((n) => lesson(n).title),
      ["الدرس الأول", "الدرس الثاني", "الدرس الثالث", "الدرس الرابع", "الدرس الخامس", "الدرس السادس"],
    );

    // ----- section sums, totals, failures -----
    assert.equal(result.sections.length, 3);
    assert.deepEqual(
      result.sections.map((s) => [s.title, s.videos, s.seconds]),
      [
        ["القسم الأول", 2, 16],
        ["القسم الثاني", 2, 9],
        ["القسم الثالث", 1, 8],
      ],
    );
    assert.deepEqual(result.totals, { sections: 3, lessons: 6, videos: 5, seconds: 33 });
    assert.deepEqual(result.failed, []);
    assert.deepEqual(result.unknown, []);
    assert.equal(result.slug, "test");

    // progress reached the final (done === total) at least once
    assert.ok(progress.some(([d, t]) => d === t && t === 6));

    // ----- exact CSV layout -----
    const expectedCsv =
      BOM +
      [
        "القسم,#,عنوان الدرس,المدة,ثوانٍ,النوع",
        "1. القسم الأول,1,الدرس الأول,0:07,7,bunny",
        "1. القسم الأول,2,الدرس الثاني,0:09,9,drmx",
        "2. القسم الثاني,1,الدرس الثالث,0:05,5,drmx",
        "2. القسم الثاني,2,الدرس الرابع,0:04,4,mp4",
        "3. القسم الثالث,1,الدرس الخامس,بلا فيديو,0,none",
        "3. القسم الثالث,2,الدرس السادس,0:08,8,mp4",
        "",
        "الإجمالي,,,0:33,33,0.0 ساعة",
        "",
      ].join("\r\n");
    assert.equal(toCsv(result), expectedCsv);

    // ----- HTML: total block + section badges -----
    const html = toHtml(result);
    assert.ok(html.includes("<div class=total>6 درساً · 5 فيديو · المدة الكلية <b>0:33</b> (0.0 ساعة)</div>"));
    assert.ok(html.includes("<h2>1. القسم الأول <span class=badge>2 درس · 0:16</span></h2>"));
    assert.ok(html.includes("<h2>2. القسم الثاني <span class=badge>2 درس · 0:09</span></h2>"));
    assert.ok(html.includes("<h2>3. القسم الثالث <span class=badge>2 درس · 0:08</span></h2>"));

    // ----- Cookie header only on lesson/course fetches, never on probes -----
    const courseReqs = server.requests.filter((r) => pathOf(r.url).startsWith(COURSE_PATH));
    assert.ok(courseReqs.length >= 7, "course page + six lessons + retries"); // 1 + 6 + 2 retries
    for (const r of courseReqs) {
      assert.ok(r.cookie !== undefined && r.cookie.includes("wordpress_logged_in_test="), `cookie on ${r.url}`);
    }
    const probeReqs = server.requests.filter((r) => {
      const p = pathOf(r.url);
      return p.startsWith("/embed/") || p.endsWith(".m3u8") || p.endsWith(".mp4");
    });
    assert.ok(probeReqs.length >= 4, "embed + playlists + mp4 probes");
    for (const r of probeReqs) {
      assert.equal(r.cookie, undefined, `probe must be cookie-free: ${r.url}`);
    }
  } finally {
    await server.close();
  }
});

test("analyzeCourse: zero lessons throws the Arabic 'not enrolled' error", async () => {
  const files = {
    "/courses/empty/": `<div class="tutor-accordion-item"><h4 class="tutor-accordion-item-header">قسم<div class="tooltip-wrap">x</div></h4><div class="tutor-accordion-item-body"><p>سجّل الدخول</p></div></div>`,
  };
  const server = await startRangeServer(files, "range");
  try {
    await assert.rejects(
      analyzeCourse({
        courseUrl: `${server.url}/courses/empty/`,
        fetchHtml: (u) => fetchText(u, { retries: 1 }),
      }),
      /لم يُعثر على دروس/,
    );
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------- in-memory transports

const COURSE_URL = "https://s.example/courses/c/";
const COURSE_3 =
  `<div class="tutor-accordion-item"><h4 class="tutor-accordion-item-header">قسم</h4>` +
  `<div class="tutor-accordion-item-body"><a href="/courses/c/lesson/l1/">1</a>` +
  `<a href="/courses/c/lesson/l2/">2</a><a href="/courses/c/lesson/l3/">3</a></div></div>`;
const TEXT_LESSON = `<html><head><title>درس &#8211; موقع</title></head><body><p>نص</p></body></html>`;

test("analyzeCourse: aborting mid-run rejects with the abort reason (no partial result)", async () => {
  const ac = new AbortController();
  const reason = new Error("user cancelled");
  const lessonFetches: string[] = [];
  const result = analyzeCourse({
    courseUrl: COURSE_URL,
    concurrency: 1,
    signal: ac.signal,
    // The transport ignores the signal and never settles for lessons: the
    // analyzer must still stop because it races every fetch against the signal.
    fetchHtml: (u) => {
      if (u === COURSE_URL) return Promise.resolve(COURSE_3);
      lessonFetches.push(u);
      setTimeout(() => ac.abort(reason), 10);
      return new Promise<string>(() => {});
    },
  });
  await assert.rejects(result, (e: unknown) => e === reason);
  assert.equal(lessonFetches.length, 1, "the remaining lessons were never requested");
});

test("analyzeCourse: a pre-aborted signal rejects before any fetch; a bare abort() is an AbortError", async () => {
  const pre = new AbortController();
  pre.abort(new Error("pre"));
  let fetches = 0;
  await assert.rejects(
    analyzeCourse({
      courseUrl: COURSE_URL,
      signal: pre.signal,
      fetchHtml: () => {
        fetches += 1;
        return Promise.resolve(COURSE_3);
      },
    }),
    /pre/,
  );
  assert.equal(fetches, 0);

  const bare = new AbortController();
  await assert.rejects(
    analyzeCourse({
      courseUrl: COURSE_URL,
      signal: bare.signal,
      fetchHtml: (u) => {
        if (u === COURSE_URL) return Promise.resolve(COURSE_3);
        bare.abort();
        return Promise.resolve(TEXT_LESSON);
      },
    }),
    (e: unknown) => e instanceof DOMException && e.name === "AbortError",
  );
});

test("analyzeCourse: the transport receives the analysis signal", async () => {
  const ac = new AbortController();
  const seen: Array<AbortSignal | undefined> = [];
  const r = await analyzeCourse({
    courseUrl: COURSE_URL,
    signal: ac.signal,
    fetchHtml: (u, signal) => {
      seen.push(signal);
      return Promise.resolve(u === COURSE_URL ? COURSE_3 : TEXT_LESSON);
    },
  });
  assert.equal(r.totals.lessons, 3);
  assert.equal(seen.length, 4);
  assert.ok(seen.every((s) => s === ac.signal));
});

test("analyzeCourse: an invalid concurrency (NaN / 0 / Infinity) still analyses every lesson", async () => {
  for (const concurrency of [Number.NaN, 0, -3, Number.POSITIVE_INFINITY, 2.7]) {
    const r = await analyzeCourse({
      courseUrl: COURSE_URL,
      concurrency,
      retryConcurrency: concurrency,
      fetchHtml: (u) => Promise.resolve(u === COURSE_URL ? COURSE_3 : TEXT_LESSON),
    });
    assert.equal(r.totals.lessons, 3, `concurrency ${concurrency}`);
    assert.deepEqual(r.failed, []);
    assert.equal(r.sections[0]?.lessons.every((l) => l.type === "none" && l.title === "درس"), true);
  }
});
