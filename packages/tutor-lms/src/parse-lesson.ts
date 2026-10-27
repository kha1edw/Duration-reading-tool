// Lesson-page parsing: port of lesson_title() and the video-source detection
// inside lesson_duration() from course_duration.py, generalised to Tutor LMS
// 2.x–4.x markup and widened with two explicit "no readable source" kinds.

import type { BunnyRef } from "@course-analyzer/video-probe";
import { findBunnyEmbed, parseBunnyEmbedUrl } from "@course-analyzer/video-probe";
import { cleanText } from "./parse-course.js";

/** A lesson's detected video source (or the lack of one). */
export type LessonVideoSource =
  | { kind: "bunny"; ref: BunnyRef }
  | { kind: "drmx"; url: string }
  | { kind: "mp4"; url: string }
  | { kind: "unknown"; hint: string }
  | { kind: "none" };

/** A parsed lesson: its title plus the detected video source. */
export interface ParsedLesson {
  title: string;
  source: LessonVideoSource;
}

/** Optional context for lesson parsing. */
export interface LessonParseOptions {
  /**
   * The course title, when known. A title candidate equal to it is skipped:
   * Tutor's single-lesson top bar renders the COURSE name, and some themes put
   * it into the document title as well.
   */
  courseTitle?: string | null;
}

// ---------------------------------------------------------------- regexes

// DRM-X wrapper: <div id="Xvast_Video_URL" ...>URL</div> (dotall, non-greedy).
const XVAST_RE = /<div id="Xvast_Video_URL"[^>]*>([\s\S]*?)<\/div>/;
// Direct MP4 inside a <source> or <video> element (case-insensitive attrs).
const MP4_SOURCE_RE = /<source[^>]+src="([^"]+\.mp4[^"]*)"/i;
const MP4_VIDEO_RE = /<video[^>]+src="([^"]+\.mp4[^"]*)"/i;
// Bunny embed URL without a scheme (protocol-relative `//host/...` or bare host),
// the way the old tool's BUNNY_RE matched; widened to every Bunny embed host.
const BUNNY_LOOSE_RE =
  /(?:iframe\.mediadelivery\.net|player\.mediadelivery\.net|video\.bunnycdn\.com)\/(?:embed|play)\/\d+\/[0-9a-f-]{32,40}[^"'\s<>]*/i;
// Every <iframe ...> opening tag (used only to describe a non-Bunny embed).
const IFRAME_TAG_RE_G = /<iframe\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*["']([^"']+)["']/i;
// A <video> element of any kind.
const VIDEO_TAG_RE = /<video[\s/>]/i;
// An HLS playlist reference (attribute value or inline-script string).
const M3U8_RE = /\.m3u8(?:[?#"'\s<>)]|$)/i;

// Lesson-title sources.
const LESSON_TITLE_DIV_RE =
  /<div[^>]*class="[^"]*tutor-course-topic-single-header-title[^"]*"[^>]*>([\s\S]*?)<\/div>/i;
const LESSON_TITLE_H1_RE = /<h1[^>]*class="[^"]*tutor-lesson[^"]*"[^>]*>([\s\S]*?)<\/h1>/i;
const PAGE_TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;
// Site-name separators in <title>, by priority: WordPress' default en dash
// family first, then the pipe, then the plain hyphen (which may also appear
// inside a lesson's own name).
const TITLE_SEPARATORS = ["&#8211;", " – ", " — ", " | ", " - "] as const;

// Iframe hosts that never carry a lesson video (tag managers, captchas, social
// widgets, chat, forms, payments). Entries starting with '.' also match
// subdomains; others match exactly.
const NON_PLAYER_IFRAME_HOSTS: ReadonlyArray<string> = [
  ".googletagmanager.com",
  ".doubleclick.net",
  ".googlesyndication.com",
  ".google-analytics.com",
  ".googleadservices.com",
  ".hotjar.com",
  ".clarity.ms",
  "google.com",
  "www.google.com",
  ".recaptcha.net",
  ".gstatic.com",
  ".hcaptcha.com",
  "challenges.cloudflare.com",
  ".facebook.com",
  ".facebook.net",
  "platform.twitter.com",
  "syndication.twitter.com",
  ".disqus.com",
  ".tawk.to",
  ".intercom.io",
  ".crisp.chat",
  ".zendesk.com",
  ".hubspot.com",
  ".hsforms.net",
  ".typeform.com",
  ".calendly.com",
  ".paypal.com",
  ".stripe.com",
];

// ---------------------------------------------------------------- helpers

/** Resolve a possibly-relative URL against the lesson URL; never throws. */
function resolveHref(href: string, baseUrl: string): string {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return href;
  }
}

/** Parsed host parts of a possibly-relative URL, or null when it cannot be parsed. */
function hostOf(href: string, baseUrl: string): { host: string; hostname: string; protocol: string } | null {
  try {
    const u = new URL(href, baseUrl);
    return { host: u.host, hostname: u.hostname.toLowerCase(), protocol: u.protocol };
  } catch {
    return null;
  }
}

/** Decode the last path segment of a URL as a human-ish title. */
function titleFromUrl(lessonUrl: string): string {
  const seg = lessonUrl.replace(/\/+$/, "").split("/").pop() ?? "";
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/** Whitespace- and case-insensitive key for comparing titles. */
function compareKey(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

// ---------------------------------------------------------------- title

/** The document title minus its site suffix, decoded first (so `&ndash;` counts). */
function titleFromDocumentTitle(html: string): string | null {
  const m = PAGE_TITLE_RE.exec(html);
  if (!m || m[1] === undefined) return null;
  const decoded = cleanText(m[1]);
  for (const sep of TITLE_SEPARATORS) {
    const idx = decoded.indexOf(sep);
    if (idx >= 0) {
      const t = decoded.slice(0, idx).trim();
      return t || null;
    }
  }
  return decoded || null;
}

/**
 * Extract a lesson's title. Order: an explicit `<h1 class="...tutor-lesson...">`,
 * then the page `<title>` minus its site suffix (what the old tool produced on
 * real Tutor pages), then Tutor's single-lesson top-bar div, then the decoded
 * last URL segment. A `<title>` / top-bar candidate equal to the course title is
 * skipped — in Tutor 2.x/3.x that top bar shows the course name, not the lesson.
 */
export function lessonTitle(html: string, lessonUrl: string, opts: LessonParseOptions = {}): string {
  const h1 = LESSON_TITLE_H1_RE.exec(html);
  if (h1 && h1[1] !== undefined) {
    const t = cleanText(h1[1]);
    if (t) return t;
  }

  const rejected = compareKey(opts.courseTitle ?? "");
  const accept = (t: string | null): t is string =>
    t !== null && t !== "" && (rejected === "" || compareKey(t) !== rejected);

  const fromTitle = titleFromDocumentTitle(html);
  if (accept(fromTitle)) return fromTitle;

  const div = LESSON_TITLE_DIV_RE.exec(html);
  if (div && div[1] !== undefined) {
    const t = cleanText(div[1]);
    if (accept(t)) return t;
  }

  return titleFromUrl(lessonUrl);
}

// ---------------------------------------------------------------- source

/** Bunny embed anywhere in the page, including scheme-less / protocol-relative forms. */
function findBunny(html: string): BunnyRef | null {
  const direct = findBunnyEmbed(html);
  if (direct) return direct;
  const loose = BUNNY_LOOSE_RE.exec(html);
  if (!loose) return null;
  return parseBunnyEmbedUrl("https://" + loose[0].replace(/&amp;/gi, "&"));
}

/** The parts of a lesson page the player heuristics may look at. */
interface LessonScope {
  /** Visible markup: body (or whole page) without scripts, styles, links, noscript and comments. */
  markup: string;
  /** Text of inline <script> blocks (no src attribute) in the same scope. */
  inlineScripts: string;
  /** The whole scope (body or page), untouched. */
  all: string;
}

/** Narrow the page to its body and split it into visible markup vs. inline scripts. */
function lessonScope(html: string): LessonScope {
  const body = /<body(?:\s[^>]*)?>([\s\S]*?)(?:<\/body\s*>|$)/i.exec(html);
  const all = body && body[1] !== undefined ? body[1] : html;
  let inlineScripts = "";
  const markup = all
    .replace(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi, (_m, attrs: string, code: string): string => {
      if (!/\bsrc\s*=/i.test(attrs)) inlineScripts += code + "\n";
      return " ";
    })
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<link\b[^>]*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  return { markup, inlineScripts, all };
}

/** Whether an iframe tag is a hidden tracking frame (zero-sized or display:none). */
function isHiddenIframe(tag: string): boolean {
  return (
    /\b(?:width|height)\s*=\s*["']?0(?:px)?["'\s/>]/i.test(tag) ||
    /display\s*:\s*none/i.test(tag) ||
    /visibility\s*:\s*hidden/i.test(tag)
  );
}

/** Whether an iframe host is a known non-player (tag manager, captcha, widget …). */
function isNonPlayerHost(hostname: string): boolean {
  return NON_PLAYER_IFRAME_HOSTS.some((e) =>
    e.startsWith(".") ? hostname === e.slice(1) || hostname.endsWith(e) : hostname === e,
  );
}

/** The first iframe that could be a video player, described by its host. */
function firstPlayerIframe(markup: string, lessonUrl: string): string | null {
  for (const m of markup.matchAll(IFRAME_TAG_RE_G)) {
    const tag = m[0];
    const src = SRC_ATTR_RE.exec(tag)?.[1];
    if (src === undefined || /^\s*(?:about|javascript|data):/i.test(src)) continue;
    if (isHiddenIframe(tag)) continue;
    const parsed = hostOf(src, lessonUrl);
    if (parsed && isNonPlayerHost(parsed.hostname)) continue;
    return parsed && parsed.host ? `iframe: ${parsed.host}` : "iframe (unknown host)";
  }
  return null;
}

/** A named player we recognise from its markup / embed code but cannot read. */
function knownPlayerHint(scope: LessonScope): string | null {
  const { markup, inlineScripts, all } = scope;
  if (/class="[^"]*\bplyr(?:__|\b)/i.test(markup) || /\bdata-plyr\b/i.test(markup) || /\bnew\s+Plyr\s*\(/.test(inlineScripts)) {
    return "plyr player";
  }
  if (
    /\bjwplayer\s*\(/i.test(inlineScripts) ||
    /(?:cdn\.jwplayer\.com|content\.jwplatform\.com)\/players\//i.test(all) ||
    /(?:id|class)="[^"]*\bjw-?player/i.test(markup)
  ) {
    return "jwplayer player";
  }
  if (/class="[^"]*\bwistia_(?:embed|async_)/i.test(markup) || /fast\.wistia\.(?:com|net)\/embed\//i.test(all)) {
    return "wistia player";
  }
  return null;
}

/** Detect a lesson's video source (bunny → drmx → mp4 → unknown → none). */
function detectSource(html: string, lessonUrl: string): LessonVideoSource {
  // 1. Bunny Stream embed (iframe / player / bunnycdn hosts), anywhere in the page.
  const bunny = findBunny(html);
  if (bunny) return { kind: "bunny", ref: bunny };

  // 2. DRM-X wrapper div. An empty div is ignored (falls through).
  const drmx = XVAST_RE.exec(html);
  if (drmx && drmx[1] !== undefined) {
    const inner = cleanText(drmx[1]);
    if (inner) return { kind: "drmx", url: resolveHref(inner, lessonUrl) };
  }

  // 3. Direct MP4 in a <source> or <video> element, anywhere in the page.
  const mp4 = MP4_SOURCE_RE.exec(html) ?? MP4_VIDEO_RE.exec(html);
  if (mp4 && mp4[1] !== undefined) {
    return { kind: "mp4", url: resolveHref(mp4[1], lessonUrl) };
  }

  // 4. A player exists but we cannot read a duration from it. These heuristics
  //    only look at the visible body: Tutor enqueues its bundled Plyr assets in
  //    <head> on EVERY lesson page, and tag managers add hidden iframes.
  const scope = lessonScope(html);
  const iframe = firstPlayerIframe(scope.markup, lessonUrl);
  if (iframe) return { kind: "unknown", hint: iframe };
  if (VIDEO_TAG_RE.test(scope.markup)) {
    return { kind: "unknown", hint: "video element without a readable mp4 source" };
  }
  if (M3U8_RE.test(scope.markup) || M3U8_RE.test(scope.inlineScripts)) {
    return { kind: "unknown", hint: "m3u8 playlist (no readable source)" };
  }
  const player = knownPlayerHint(scope);
  if (player) return { kind: "unknown", hint: player };

  // 5. No video element at all (text lesson).
  return { kind: "none" };
}

/**
 * Parse a lesson page into its title and detected video source. Source detection
 * priority matches the old tool (bunny → drmx → mp4), extended with explicit
 * 'unknown' (a player we cannot read) and 'none' (a text lesson) kinds.
 */
export function parseLessonHtml(html: string, lessonUrl: string, opts: LessonParseOptions = {}): ParsedLesson {
  return { title: lessonTitle(html, lessonUrl, opts), source: detectSource(html, lessonUrl) };
}
