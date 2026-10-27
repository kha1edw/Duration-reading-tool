import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanText, normalizeCourseUrl, parseCourseHtml } from "./parse-course.js";

test("cleanText: strips tags, decodes entities, collapses whitespace", () => {
  assert.equal(cleanText("<p>Hello <b>World</b></p>"), "Hello World");
  assert.equal(cleanText("A &amp; B"), "A & B");
  assert.equal(cleanText("x &#8211; y"), "x – y"); // numeric decimal -> en dash
  assert.equal(cleanText("hex &#x27; quote"), "hex ' quote"); // numeric hex
  assert.equal(cleanText('say &quot;hi&quot;'), 'say "hi"');
  assert.equal(cleanText("it&#39;s"), "it's");
  assert.equal(cleanText("a&nbsp;b"), "a b"); // nbsp collapses to a space
  assert.equal(cleanText("  multiple   spaces\n\ttabs  "), "multiple spaces tabs");
  assert.equal(cleanText("&unknownentity; stays"), "&unknownentity; stays");
  assert.equal(cleanText("القسم <span>الأول</span>"), "القسم الأول");
});

test("normalizeCourseUrl: lesson URLs reduce to the course URL", () => {
  assert.equal(
    normalizeCourseUrl("https://site.com/courses/abc/lesson/intro/"),
    "https://site.com/courses/abc/",
  );
  assert.equal(
    normalizeCourseUrl("https://site.com/courses/abc/lessons/intro"),
    "https://site.com/courses/abc/",
  );
  assert.equal(
    normalizeCourseUrl("https://site.com/courses/abc/lesson/intro/?x=1#frag"),
    "https://site.com/courses/abc/",
  );
});

test("normalizeCourseUrl: non-lesson URLs just gain a trailing slash", () => {
  assert.equal(normalizeCourseUrl("https://site.com/courses/abc/"), "https://site.com/courses/abc/");
  assert.equal(normalizeCourseUrl("https://site.com/courses/abc"), "https://site.com/courses/abc/");
  assert.equal(normalizeCourseUrl("not a url"), "not a url"); // unparseable -> unchanged
});

test("parseCourseHtml: PRIMARY containment path (Tutor 4.x markup)", () => {
  const base = "https://site.com/courses/trading/";
  const html = `
    <div class="tutor-course-content-wrap">
      <div class="tutor-accordion-item">
        <h4 class="tutor-accordion-item-header is-active">القسم الأول<div class="tooltip-wrap"><span>درسان</span></div></h4>
        <div class="tutor-accordion-item-body">
          <div class="tutor-course-content-list-item">
            <h5 class="tutor-course-content-list-item-title"><a href="https://site.com/courses/trading/lesson/intro/">مقدمة</a></h5>
          </div>
          <div class="tutor-course-content-list-item">
            <h5 class="tutor-course-content-list-item-title"><a href="https://site.com/courses/trading/lesson/basics/">الأساسيات</a></h5>
          </div>
        </div>
      </div>
      <div class="tutor-accordion-item">
        <h4 class="tutor-accordion-item-header">القسم الثاني<div class="tooltip-wrap">x</div></h4>
        <div class="tutor-accordion-item-body">
          <a href="/courses/trading/lesson/advanced/">متقدم</a>
          <a href="https://site.com/courses/trading/lesson/intro/">مكرر</a>
        </div>
      </div>
    </div>`;
  const out = parseCourseHtml(html, base);
  assert.equal(out.title, null);
  assert.equal(out.lessonCount, 3);
  assert.deepEqual(out.sections, [
    {
      idx: 1,
      title: "القسم الأول",
      lessonUrls: [
        "https://site.com/courses/trading/lesson/intro/",
        "https://site.com/courses/trading/lesson/basics/",
      ],
    },
    {
      idx: 2,
      title: "القسم الثاني",
      // relative href resolved; duplicate of intro (already seen) dropped
      lessonUrls: ["https://site.com/courses/trading/lesson/advanced/"],
    },
  ]);
});

test("parseCourseHtml: FALLBACK path (old h3 headers, no item wrappers)", () => {
  const base = "https://site.com/courses/c/";
  const html = `
    <div class="course-outline">
      <h3 class="tutor-accordion-item-header">الوحدة الأولى</h3>
      <ul>
        <li><a href="https://site.com/courses/c/lesson/a1/">درس أ</a></li>
        <li><a href="/courses/c/lesson/a2/">درس ب</a></li>
      </ul>
      <h3 class="tutor-accordion-item-header">الوحدة الثانية</h3>
      <ul>
        <li><a href="https://site.com/courses/c/lesson/b1/">درس ج</a></li>
        <li><a href="https://site.com/courses/c/lesson/a1/">مكرر</a></li>
      </ul>
    </div>`;
  const out = parseCourseHtml(html, base);
  assert.equal(out.lessonCount, 3);
  assert.deepEqual(out.sections, [
    {
      idx: 1,
      title: "الوحدة الأولى",
      lessonUrls: [
        "https://site.com/courses/c/lesson/a1/",
        "https://site.com/courses/c/lesson/a2/",
      ],
    },
    {
      idx: 2,
      title: "الوحدة الثانية",
      lessonUrls: ["https://site.com/courses/c/lesson/b1/"],
    },
  ]);
});

test("parseCourseHtml: no headers -> single 'الدروس' section", () => {
  const base = "https://site.com/courses/c/";
  const html = `<div><a href="https://site.com/courses/c/lesson/x1/">x</a> <a href="/courses/c/lesson/x2/">y</a></div>`;
  const out = parseCourseHtml(html, base);
  assert.deepEqual(out.sections, [
    {
      idx: 1,
      title: "الدروس",
      lessonUrls: [
        "https://site.com/courses/c/lesson/x1/",
        "https://site.com/courses/c/lesson/x2/",
      ],
    },
  ]);
  assert.equal(out.lessonCount, 2);
});

test("parseCourseHtml: not enrolled -> sections with titles but zero lessons", () => {
  const base = "https://site.com/courses/c/";
  const html = `
    <div class="tutor-accordion-item"><h4 class="tutor-accordion-item-header">القسم الأول<div class="tooltip-wrap">x</div></h4><div class="tutor-accordion-item-body"><p>سجّل الدخول للوصول إلى الدروس</p></div></div>
    <div class="tutor-accordion-item"><h4 class="tutor-accordion-item-header">القسم الثاني<div class="tooltip-wrap">y</div></h4><div class="tutor-accordion-item-body"></div></div>`;
  const out = parseCourseHtml(html, base);
  assert.equal(out.lessonCount, 0);
  assert.deepEqual(out.sections, [
    { idx: 1, title: "القسم الأول", lessonUrls: [] },
    { idx: 2, title: "القسم الثاني", lessonUrls: [] },
  ]);
});

test("parseCourseHtml: course title chain (h1 -> og:title -> <title> -> null)", () => {
  const base = "https://site.com/courses/c/";
  const h1 = `<h1 class="tutor-course-details-title">دورة التداول</h1><div>...</div>`;
  assert.equal(parseCourseHtml(h1, base).title, "دورة التداول");

  const og = `<head><meta property="og:title" content="دورة الأسهم"></head><body>x</body>`;
  assert.equal(parseCourseHtml(og, base).title, "دورة الأسهم");

  const ti = `<head><title>دورة الخيارات &#8211; أكاديمية المال</title></head>`;
  assert.equal(parseCourseHtml(ti, base).title, "دورة الخيارات");

  const none = `<div>لا يوجد عنوان</div>`;
  assert.equal(parseCourseHtml(none, base).title, null);
});

test("cleanText: full named-entity coverage like Python's html.unescape", () => {
  // Legacy semicolon-less forms, bidi marks, soft hyphen, cp1252 numeric refs, longest-prefix rule.
  assert.equal(
    cleanText("A &amp B &rlm;x&lrm; &shy; &#150; &ampersand"),
    "A & B ‏x‎ ­ – &ersand",
  );
  assert.equal(cleanText("المقدمة&rlm;"), "المقدمة‏");
  assert.equal(cleanText("x&zwnj;y&zwj;z"), "x‌y‍z");
  assert.equal(cleanText("1&nbsp2"), "1 2"); // legacy &nbsp without ';' → U+00A0 → collapsed
  assert.equal(cleanText("a&ensp;b&thinsp;c"), "a b c");
  assert.equal(cleanText("&euro;5 &hellip; &laquo;x&raquo; &sbquo;&bdquo; &dagger;&permil;"), "€5 … «x» ‚„ †‰");
  assert.equal(cleanText("&frac12; &plusmn; &micro; &sup2; &iexcl;&iquest;"), "½ ± µ ² ¡¿");
  assert.equal(cleanText("caf&eacute; &Eacute;t&eacute"), "café Été"); // Latin-1 with and without ';'
  assert.equal(cleanText("&#x80; &#146; &#0; &#xD800; &#1114112;"), "€ ’ � � �");
  assert.equal(cleanText("&#1;a&#8;"), "a"); // invalid control code points are dropped
  assert.equal(cleanText("&#8211 x"), "– x"); // numeric without ';'
  assert.equal(cleanText("&copyright; &notit;"), "©right; ¬it;"); // longest legacy prefix, like html.unescape
  assert.equal(cleanText("&apos &unknown &x;"), "&apos &unknown &x;"); // apos is not legacy; unknown names untouched
});

test("normalizeCourseUrl: drops the fragment, keeps the query string", () => {
  assert.equal(normalizeCourseUrl("https://site.com/courses/abc/#curriculum"), "https://site.com/courses/abc/");
  assert.equal(
    normalizeCourseUrl("https://site.com/courses/abc?utm_source=tg#x"),
    "https://site.com/courses/abc/?utm_source=tg",
  );
});
