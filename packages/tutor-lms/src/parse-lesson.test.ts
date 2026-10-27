import { test } from "node:test";
import assert from "node:assert/strict";
import { lessonTitle, parseLessonHtml } from "./parse-lesson.js";

const LESSON = "https://site.com/courses/c/lesson/l1/";
const GUID = "abcdef12-3456-7890-abcd-ef1234567890";
const HEX32 = "abcdef0123456789abcdef0123456789";
const COURSE = "دورة الأسواق المالية";

/**
 * A realistic Tutor LMS 2.x/3.x lesson page: `<title>` = lesson + site suffix,
 * Tutor's bundled Plyr assets enqueued in <head> on every lesson page, a tag
 * manager noscript iframe, and the single-lesson top bar whose title div renders
 * the COURSE title (templates/single/common/header.php).
 */
function tutorPage(title: string, body: string): string {
  return (
    `<!doctype html><html lang="ar"><head><meta charset="utf-8">` +
    `<title>${title} &#8211; أكاديمية H2</title>` +
    `<link rel="stylesheet" href="https://site.com/wp-content/plugins/tutor/assets/packages/plyr/plyr.css">` +
    `<script src="https://site.com/wp-content/plugins/tutor/assets/packages/plyr/plyr.polyfilled.min.js"></script>` +
    `</head><body class="single-lesson">` +
    `<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-ABC" height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>` +
    `<div class="tutor-course-topic-single-header tutor-single-page-top-bar">` +
    `<div class="tutor-course-topic-single-header-title tutor-fs-6 tutor-ml-12 tutor-ml-xl-24">\n\t\t${COURSE}\n\t</div></div>` +
    `<div class="tutor-course-topic-single-body">${body}</div>` +
    `</body></html>`
  );
}

// ---------------------------------------------------------------- source

test("parseLessonHtml: bunny across hosts, with token passthrough", () => {
  const iframe = parseLessonHtml(
    `<div><iframe src="https://iframe.mediadelivery.net/embed/123/${GUID}"></iframe></div>`,
    LESSON,
  );
  assert.equal(iframe.source.kind, "bunny");
  if (iframe.source.kind !== "bunny") throw new Error("unreachable");
  assert.equal(iframe.source.ref.libraryId, "123");
  assert.equal(iframe.source.ref.videoId, GUID);

  const player = parseLessonHtml(
    `<a href="https://player.mediadelivery.net/play/456/${HEX32}">x</a>`,
    LESSON,
  );
  assert.equal(player.source.kind, "bunny");

  const token = parseLessonHtml(
    `<iframe src="https://iframe.mediadelivery.net/embed/789/${GUID}?token=A&amp;expires=B"></iframe>`,
    LESSON,
  );
  if (token.source.kind !== "bunny") throw new Error("expected bunny");
  assert.equal(token.source.ref.libraryId, "789");
  assert.equal(token.source.ref.token, "A");
  assert.equal(token.source.ref.expires, "B");
});

test("parseLessonHtml: a protocol-relative Bunny embed (no scheme) is still 'bunny'", () => {
  const parsed = parseLessonHtml(
    tutorPage("درس", `<iframe src="//iframe.mediadelivery.net/embed/55/${GUID}?token=T&amp;expires=E" allowfullscreen></iframe>`),
    LESSON,
  );
  assert.equal(parsed.source.kind, "bunny");
  if (parsed.source.kind !== "bunny") throw new Error("unreachable");
  assert.equal(parsed.source.ref.libraryId, "55");
  assert.equal(parsed.source.ref.videoId, GUID);
  assert.equal(parsed.source.ref.token, "T");
  assert.equal(parsed.source.ref.expires, "E");
});

test("parseLessonHtml: drmx div decodes entities, trims and resolves a relative URL", () => {
  const html = `<div id="Xvast_Video_URL" data-x="1">\n   /videos/lesson1.mp4?token=a&amp;b=2   \n</div>`;
  const parsed = parseLessonHtml(html, LESSON);
  assert.equal(parsed.source.kind, "drmx");
  if (parsed.source.kind !== "drmx") throw new Error("unreachable");
  assert.equal(parsed.source.url, "https://site.com/videos/lesson1.mp4?token=a&b=2");
});

test("parseLessonHtml: an empty drmx div falls through to mp4", () => {
  const html = `<div id="Xvast_Video_URL">   </div><source src="/media/clip.mp4" type="video/mp4">`;
  const parsed = parseLessonHtml(html, LESSON);
  assert.equal(parsed.source.kind, "mp4");
  if (parsed.source.kind !== "mp4") throw new Error("unreachable");
  assert.equal(parsed.source.url, "https://site.com/media/clip.mp4");
});

test("parseLessonHtml: an empty drmx div with no other source is 'none'", () => {
  const parsed = parseLessonHtml(`<div id="Xvast_Video_URL"></div><p>نص</p>`, LESSON);
  assert.equal(parsed.source.kind, "none");
});

test("parseLessonHtml: mp4 via <source> (absolute) and via <video src> (relative)", () => {
  const src = parseLessonHtml(
    `<video controls><source src="https://cdn.site.com/a.mp4?sig=1" type="video/mp4"></video>`,
    LESSON,
  );
  if (src.source.kind !== "mp4") throw new Error("expected mp4");
  assert.equal(src.source.url, "https://cdn.site.com/a.mp4?sig=1");

  const vid = parseLessonHtml(`<video src="/media/b.mp4" controls></video>`, LESSON);
  if (vid.source.kind !== "mp4") throw new Error("expected mp4");
  assert.equal(vid.source.url, "https://site.com/media/b.mp4");
});

test("parseLessonHtml: unknown — youtube iframe reports the host", () => {
  const parsed = parseLessonHtml(
    `<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" allowfullscreen></iframe>`,
    LESSON,
  );
  assert.equal(parsed.source.kind, "unknown");
  if (parsed.source.kind !== "unknown") throw new Error("unreachable");
  assert.match(parsed.source.hint, /youtube\.com/);
});

test("parseLessonHtml: unknown — a vimeo iframe inside a realistic Tutor page", () => {
  const parsed = parseLessonHtml(
    tutorPage("درس", `<div class="plyr__video-embed"><iframe src="https://player.vimeo.com/video/123"></iframe></div>`),
    LESSON,
  );
  assert.equal(parsed.source.kind, "unknown");
  if (parsed.source.kind !== "unknown") throw new Error("unreachable");
  assert.equal(parsed.source.hint, "iframe: player.vimeo.com");
});

test("parseLessonHtml: unknown — <video> with a blob src (no mp4)", () => {
  const parsed = parseLessonHtml(`<video src="blob:https://site.com/xyz" controls></video>`, LESSON);
  assert.equal(parsed.source.kind, "unknown");
  if (parsed.source.kind !== "unknown") throw new Error("unreachable");
  assert.match(parsed.source.hint, /video element/);
});

test("parseLessonHtml: unknown — a bare m3u8 reference in an inline script", () => {
  const parsed = parseLessonHtml(`<script>var s="https://cdn.site.com/x/index.m3u8";</script>`, LESSON);
  assert.equal(parsed.source.kind, "unknown");
  if (parsed.source.kind !== "unknown") throw new Error("unreachable");
  assert.match(parsed.source.hint, /m3u8/);
});

test("parseLessonHtml: a text lesson with no player is 'none'", () => {
  const parsed = parseLessonHtml(`<article><h2>مقال</h2><p>لا يوجد فيديو هنا.</p></article>`, LESSON);
  assert.equal(parsed.source.kind, "none");
});

test("parseLessonHtml: realistic Tutor text lesson (Plyr assets in <head>, GTM iframe) is 'none' with the LESSON title", () => {
  const html = tutorPage("جروبات الدعم الفني", `<div class="tutor-fs-6 tutor-color-secondary"><p>انضمّ إلى جروب الدعم.</p></div>`);
  const parsed = parseLessonHtml(html, LESSON, { courseTitle: COURSE });
  assert.deepEqual(parsed.source, { kind: "none" });
  assert.equal(parsed.title, "جروبات الدعم الفني");
  // The same outcome when the course title is not known.
  assert.equal(parseLessonHtml(html, LESSON).title, "جروبات الدعم الفني");
});

test("parseLessonHtml: captcha / hidden / about:blank iframes and external player libraries are not players", () => {
  const recaptcha = tutorPage(
    "درس",
    `<form><iframe src="https://www.google.com/recaptcha/api2/anchor?k=abc" width="304" height="78"></iframe></form>`,
  );
  assert.equal(parseLessonHtml(recaptcha, LESSON).source.kind, "none");

  const hidden = `<body><iframe src="https://pixel.example.net/track" width="0" height="0"></iframe><p>نص</p></body>`;
  assert.equal(parseLessonHtml(hidden, LESSON).source.kind, "none");

  const blank = `<body><iframe src="about:blank"></iframe><p>نص</p></body>`;
  assert.equal(parseLessonHtml(blank, LESSON).source.kind, "none");

  const jwLib = `<head><script src="https://cdn.jwplayer.com/libraries/abc123.js"></script></head><body><p>نص</p></body>`;
  assert.equal(parseLessonHtml(jwLib, LESSON).source.kind, "none");

  const plyrComment = `<body><!-- plyr is loaded by the theme --><p>نص</p></body>`;
  assert.equal(parseLessonHtml(plyrComment, LESSON).source.kind, "none");
});

test("parseLessonHtml: real player markup in the body is still 'unknown'", () => {
  const plyr = parseLessonHtml(tutorPage("درس", `<div class="plyr__video-embed" id="player"></div>`), LESSON);
  assert.deepEqual(plyr.source, { kind: "unknown", hint: "plyr player" });

  const jw = parseLessonHtml(
    tutorPage("درس", `<div id="myPlayer"></div><script>jwplayer("myPlayer").setup({ file: "https://x/y" });</script>`),
    LESSON,
  );
  assert.deepEqual(jw.source, { kind: "unknown", hint: "jwplayer player" });

  const jwEmbed = parseLessonHtml(
    tutorPage("درس", `<script src="https://cdn.jwplayer.com/players/AbCdEfGh-XyZ12345.js"></script>`),
    LESSON,
  );
  assert.deepEqual(jwEmbed.source, { kind: "unknown", hint: "jwplayer player" });

  const wistia = parseLessonHtml(
    tutorPage("درس", `<div class="wistia_embed wistia_async_abc123 videoFoam=true"></div>`),
    LESSON,
  );
  assert.deepEqual(wistia.source, { kind: "unknown", hint: "wistia player" });

  const hls = parseLessonHtml(tutorPage("درس", `<video id="v" data-src="https://cdn/x/master.m3u8"></video>`), LESSON);
  assert.equal(hls.source.kind, "unknown");
});

// ---------------------------------------------------------------- title

test("lessonTitle: an explicit h1.tutor-lesson wins over <title> and the top-bar div", () => {
  const html =
    `<div class="tutor-course-topic-single-header-title">${COURSE}</div>` +
    `<h1 class="tutor-lesson-title">عنوان H1</h1><title>Page &#8211; Site</title>`;
  assert.equal(lessonTitle(html, LESSON), "عنوان H1");
  assert.equal(lessonTitle(html, LESSON, { courseTitle: COURSE }), "عنوان H1");
});

test("lessonTitle: <title> beats the Tutor top-bar div (which holds the course title)", () => {
  const html =
    `<div class="tutor-course-topic-single-header-title tutor-fs-6">${COURSE}</div>` +
    `<title>ما هي الاسواق المالية &#8211; أكاديمية H2</title>`;
  assert.equal(lessonTitle(html, LESSON), "ما هي الاسواق المالية");
  assert.equal(lessonTitle(html, LESSON, { courseTitle: COURSE }), "ما هي الاسواق المالية");
});

test("lessonTitle: the top-bar div is a fallback, but never yields the course title", () => {
  const html = `<div class="tutor-course-topic-single-header-title">عنوان من الهيدر</div>`;
  assert.equal(lessonTitle(html, LESSON), "عنوان من الهيدر");
  assert.equal(lessonTitle(html, LESSON, { courseTitle: "دورة أخرى" }), "عنوان من الهيدر");

  const courseOnly = `<div class="tutor-course-topic-single-header-title">\n ${COURSE} \n</div>`;
  assert.equal(lessonTitle(courseOnly, LESSON, { courseTitle: COURSE }), "l1"); // → URL slug
  assert.equal(lessonTitle(courseOnly, LESSON), COURSE); // unknown course title: nothing to reject
});

test("lessonTitle: a <title> equal to the course title is skipped too", () => {
  const html =
    `<title>${COURSE} – أكاديمية H2</title>` + `<div class="tutor-course-topic-single-header-title">${COURSE}</div>`;
  assert.equal(lessonTitle(html, LESSON, { courseTitle: COURSE }), "l1");
});

test("lessonTitle: falls back to <title> alone, then to the URL segment", () => {
  assert.equal(lessonTitle(`<title>مجرد عنوان</title>`, LESSON), "مجرد عنوان");
  const url = "https://site.com/courses/c/lesson/%D8%A7%D9%84%D8%AF%D8%B1%D8%B3/";
  assert.equal(lessonTitle(`<div></div>`, url), "الدرس");
});

test("lessonTitle: splits <title> on the site-name separator after decoding entities", () => {
  assert.equal(lessonTitle(`<title>الدرس الأول &#8211; أكاديمية المال</title>`, LESSON), "الدرس الأول");
  assert.equal(lessonTitle(`<title>الدرس &ndash; H2</title>`, LESSON), "الدرس"); // named entity (old tool: decode first)
  assert.equal(lessonTitle(`<title>الدرس &#x2013; H2</title>`, LESSON), "الدرس");
  assert.equal(lessonTitle(`<title>Course Name – Site</title>`, LESSON), "Course Name");
  assert.equal(lessonTitle(`<title>Lesson | Academy</title>`, LESSON), "Lesson");
  assert.equal(lessonTitle(`<title>Intro - Site</title>`, LESSON), "Intro");
});

test("lessonTitle: the en-dash site suffix wins over a hyphen inside the lesson name", () => {
  assert.equal(lessonTitle(`<title>الدرس 2 - الجزء الأول &#8211; أكاديمية H2</title>`, LESSON), "الدرس 2 - الجزء الأول");
  assert.equal(lessonTitle(`<title>Part 1 - Intro | Academy</title>`, LESSON), "Part 1 - Intro");
});
