// Shared test fixture: a Tutor-LMS-shaped course with six lessons, served by
// video-probe's startRangeServer. Used by the analyze and CLI end-to-end tests.
// Not a test file itself (no node:test registrations here).

import type { FileHandler, FileValue } from "@course-analyzer/video-probe";
import { buildSyntheticMp4 } from "@course-analyzer/video-probe";

/** Bunny video GUID used by the bunny lesson fixture. */
export const GUID = "abcdef12-3456-7890-abcd-ef1234567890";
/** Bunny library id used by the bunny lesson fixture. */
export const LIB = "55";
/** The course page path on the fixture server. */
export const COURSE_PATH = "/courses/test/";

// Bunny embed page: references a pull zone (rewritten to the local server).
const EMBED_HTML = `<!doctype html><html><head>
<script type="application/ld+json">{"@type":"VideoObject","duration":"PT7S"}</script>
</head><body><script>window.cdn="https://vz-abc123.b-cdn.net/${GUID}/";</script></body></html>`;

const MASTER = ["#EXTM3U", "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360", "media.m3u8", ""].join("\n");
// 3.0 + 4.0 = 7.0 seconds.
const MEDIA = ["#EXTM3U", "#EXT-X-TARGETDURATION:4", "#EXTINF:3.0,", "s0.ts", "#EXTINF:4.0,", "s1.ts", "#EXT-X-ENDLIST", ""].join("\n");

/** The course title as Tutor renders it in the lesson top bar. */
export const COURSE_TITLE = "دورة الاختبار";

/**
 * A realistic Tutor LMS lesson page: the document title carries the lesson name
 * plus the site suffix, Tutor's bundled Plyr assets are enqueued in <head>, a
 * tag-manager noscript iframe sits in <body>, and the single-lesson top bar
 * shows the COURSE title (as themeum/tutor templates/single/common/header.php
 * does). Only `body` differs between lessons.
 */
function lessonPage(title: string, body: string): string {
  return (
    `<!doctype html><html lang=ar><head><title>${title} &#8211; أكاديمية الاختبار</title>\n` +
    `<link rel="stylesheet" href="/wp-content/plugins/tutor/assets/packages/plyr/plyr.css">\n` +
    `<script src="/wp-content/plugins/tutor/assets/packages/plyr/plyr.polyfilled.min.js"></script>\n` +
    `</head><body>\n` +
    `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-TEST" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>\n` +
    `<div class="tutor-course-topic-single-header tutor-single-page-top-bar">` +
    `<div class="tutor-course-topic-single-header-title tutor-fs-6 tutor-ml-12">${COURSE_TITLE}</div></div>\n` +
    `<div class="tutor-course-topic-single-body">${body}</div>\n` +
    `</body></html>`
  );
}

const COURSE_HTML = `<!doctype html><html lang=ar><head><title>${COURSE_TITLE} &#8211; أكاديمية الاختبار</title></head>
<body>
<h1 class="tutor-course-details-title">${COURSE_TITLE}</h1>
<div class="tutor-course-content-wrap">
  <div class="tutor-accordion-item">
    <h4 class="tutor-accordion-item-header">القسم الأول<div class="tooltip-wrap">x</div></h4>
    <div class="tutor-accordion-item-body">
      <a href="/courses/test/lesson/l1/">الدرس الأول</a>
      <a href="/courses/test/lesson/l2/">الدرس الثاني</a>
    </div>
  </div>
  <div class="tutor-accordion-item">
    <h4 class="tutor-accordion-item-header">القسم الثاني<div class="tooltip-wrap">x</div></h4>
    <div class="tutor-accordion-item-body">
      <a href="/courses/test/lesson/l3/">الدرس الثالث</a>
      <a href="/courses/test/lesson/l4/">الدرس الرابع</a>
    </div>
  </div>
  <div class="tutor-accordion-item">
    <h4 class="tutor-accordion-item-header">القسم الثالث<div class="tooltip-wrap">x</div></h4>
    <div class="tutor-accordion-item-body">
      <a href="/courses/test/lesson/l5/">الدرس الخامس</a>
      <a href="/courses/test/lesson/l6/">الدرس السادس</a>
    </div>
  </div>
</div>
</body></html>`;

/** Expected per-lesson durations (seconds) for the fixture, keyed by lesson id. */
export const EXPECTED_SECONDS: Record<string, number> = { l1: 7, l2: 9, l3: 5, l4: 4, l5: 0, l6: 8 };

/**
 * Build a fresh fixture files map (keyed by pathname). Lesson 6's page returns
 * HTTP 500 on its first two GETs and the real page afterwards, to exercise the
 * analyzer's retry rounds. A new map has its own independent retry counter.
 */
export function buildCourseFiles(): Record<string, FileValue> {
  let l6calls = 0;
  const l6Html = lessonPage("الدرس السادس", `<source src="/v6.mp4" type="video/mp4">`);
  const l6Handler: FileHandler = () => {
    l6calls += 1;
    return l6calls <= 2
      ? { status: 500, body: "err" }
      : { status: 200, body: l6Html, contentType: "text/html; charset=utf-8" };
  };

  return {
    [COURSE_PATH]: COURSE_HTML,
    [`${COURSE_PATH}lesson/l1/`]: lessonPage(
      "الدرس الأول",
      `<iframe src="https://iframe.mediadelivery.net/embed/${LIB}/${GUID}"></iframe>`,
    ),
    [`${COURSE_PATH}lesson/l2/`]: lessonPage("الدرس الثاني", `<div id="Xvast_Video_URL">/v2.mp4</div>`),
    [`${COURSE_PATH}lesson/l3/`]: lessonPage("الدرس الثالث", `<div id="Xvast_Video_URL">/v3.mp4</div>`),
    [`${COURSE_PATH}lesson/l4/`]: lessonPage("الدرس الرابع", `<source src="/v4.mp4" type="video/mp4">`),
    [`${COURSE_PATH}lesson/l5/`]: lessonPage("الدرس الخامس", `<p>درس نصّي بلا فيديو.</p>`),
    [`${COURSE_PATH}lesson/l6/`]: l6Handler,
    [`/embed/${LIB}/${GUID}`]: EMBED_HTML,
    [`/${GUID}/playlist.m3u8`]: MASTER,
    [`/${GUID}/media.m3u8`]: MEDIA,
    "/v2.mp4": buildSyntheticMp4({ seconds: EXPECTED_SECONDS.l2 ?? 9 }),
    "/v3.mp4": buildSyntheticMp4({ seconds: EXPECTED_SECONDS.l3 ?? 5 }),
    "/v4.mp4": buildSyntheticMp4({ seconds: EXPECTED_SECONDS.l4 ?? 4 }),
    "/v6.mp4": buildSyntheticMp4({ seconds: EXPECTED_SECONDS.l6 ?? 8 }),
  };
}

/** The hosts the tests rewrite to the local server (bunny embed + pull zone). */
export function bunnyRewriteMap(serverUrl: string): Record<string, string> {
  return {
    "iframe.mediadelivery.net": serverUrl,
    "vz-abc123.b-cdn.net": serverUrl,
  };
}
