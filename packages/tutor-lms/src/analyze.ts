// Course analysis orchestration: port of lesson_duration() and the main()
// worker-pool / retry-round / aggregation logic from course_duration.py,
// made transport-agnostic (the HTML fetcher is injected).

import type { HttpOptions } from "@course-analyzer/video-probe";
import { bunnyDurationSeconds, mp4DurationSeconds } from "@course-analyzer/video-probe";
import type { CourseResult, LessonResult, SectionResult } from "./types.js";
import { normalizeCourseUrl, parseCourseHtml } from "./parse-course.js";
import type { LessonParseOptions } from "./parse-lesson.js";
import { parseLessonHtml } from "./parse-lesson.js";

/**
 * Injected HTML transport (CLI: fetch + Cookie header; adapter: Playwright).
 * The optional signal is the analysis' AbortSignal, so a transport can cancel
 * its in-flight request; transports that ignore it are still raced against it.
 */
export type FetchHtml = (url: string, signal?: AbortSignal) => Promise<string>;

/** Options controlling a whole-course analysis. */
export interface AnalyzeOptions {
  courseUrl: string;
  fetchHtml: FetchHtml;
  /** Worker-pool size for the first pass (old WORKERS); default 8. */
  concurrency?: number;
  /** Number of retry rounds for transient failures; default 3. */
  retryRounds?: number;
  /** Worker-pool size during retry rounds; default 4. */
  retryConcurrency?: number;
  /** Cap on lessons visited (CLI reads MAX_LESSON_VISITS); default Infinity. */
  maxLessons?: number;
  /** Options forwarded to video-probe (fetchImpl for tests, timeouts, log). */
  http?: HttpOptions;
  /** Shared libraryId → pull-zone host cache across the whole job. */
  hostCache?: Map<string, string>;
  /** Progress callback invoked after each lesson completes (done, total). */
  onProgress?: (done: number, total: number) => void;
  /** Arabic progress / retry log sink (defaults to a no-op). */
  log?: (msg: string) => void;
  /** Cancels the analysis: analyzeCourse rejects with the signal's reason. */
  signal?: AbortSignal;
}

const DEFAULT_CONCURRENCY = 8;
const DEFAULT_RETRY_ROUNDS = 3;
const DEFAULT_RETRY_CONCURRENCY = 4;

// ---------------------------------------------------------------- helpers

/** Round to one decimal place, matching the old round(x, 1). */
function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

/** A probe's seconds rounded to one decimal; a non-finite or negative value is an error. */
function probeSeconds(raw: number, what: string): number {
  const s = round1(raw);
  if (!Number.isFinite(s) || s < 0) throw new Error(`invalid duration from ${what} probe (${String(raw)})`);
  return s;
}

/** The scheme+host origin of a URL with a trailing slash (Referer for MP4 probes). */
function originSlash(url: string): string {
  try {
    return new URL(url).origin + "/";
  } catch {
    return url;
  }
}

/** Decode the last path segment of a URL as a fallback lesson title. */
function titleFromUrl(url: string): string {
  const seg = url.replace(/\/+$/, "").split("/").pop() ?? "";
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

/** The signal's reason, or a standard AbortError when none was given. */
function abortError(signal: AbortSignal): unknown {
  const reason: unknown = signal.reason;
  return reason ?? new DOMException("The operation was aborted", "AbortError");
}

/** Race a promise against an AbortSignal (rejects with the abort reason). */
function withAbort<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) {
    p.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * Compute the file-system-safe slug for a course URL from its PATH only (old:
 * unquote last segment, replace reserved characters with '_', cap at 60 chars,
 * 'course' when empty). Query strings and fragments never reach the slug.
 */
export function slugFromUrl(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/, 1)[0] ?? "";
  }
  const seg = path.replace(/\/+$/, "").split("/").pop() ?? "";
  let slug: string;
  try {
    slug = decodeURIComponent(seg);
  } catch {
    slug = seg;
  }
  if (!slug) slug = "course";
  return slug.replace(/[\\/:*?"<>|]+/g, "_").slice(0, 60);
}

/** Whether a lesson counts as a timed video for section/total sums. */
function isCountableVideo(l: LessonResult): boolean {
  return !!l.seconds && l.type !== "none" && l.type !== "error";
}

/**
 * Run an async worker over items with a bounded concurrency. An invalid
 * concurrency (NaN, 0, negative, Infinity) falls back to `fallback`; the pool
 * always visits every item.
 */
async function runPool<T>(
  items: readonly T[],
  concurrency: number | undefined,
  fallback: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const wanted =
    concurrency !== undefined && Number.isFinite(concurrency) && concurrency >= 1 ? Math.floor(concurrency) : fallback;
  const lanes = Math.max(1, Math.min(wanted, items.length));
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const idx = next;
      next += 1;
      const item = items[idx];
      if (item === undefined) continue;
      await worker(item);
    }
  };
  await Promise.all(Array.from({ length: lanes }, () => run()));
}

// ---------------------------------------------------------------- lesson

/**
 * Analyse one lesson: fetch its HTML, detect the video source, and read the
 * duration from metadata. A 'none' lesson is 0s; an 'unknown' player yields a
 * null duration with its hint; any thrown error becomes a truncated 'error'.
 * `ctx.courseTitle` lets the title extraction skip the course name.
 */
export async function lessonDuration(
  url: string,
  opts: AnalyzeOptions,
  ctx: LessonParseOptions = {},
): Promise<LessonResult> {
  let title = titleFromUrl(url);
  try {
    const html = await withAbort(opts.fetchHtml(url, opts.signal), opts.signal);
    const parsed = parseLessonHtml(html, url, ctx);
    title = parsed.title;
    const source = parsed.source;
    switch (source.kind) {
      case "bunny": {
        const probe: HttpOptions & { hostCache?: Map<string, string>; lessonUrl?: string } = {
          ...opts.http,
          lessonUrl: url,
        };
        if (opts.hostCache) probe.hostCache = opts.hostCache;
        if (opts.signal) probe.signal = opts.signal;
        const res = await bunnyDurationSeconds(source.ref, probe);
        return { url, title, seconds: probeSeconds(res.seconds, "bunny"), type: "bunny" };
      }
      case "drmx": {
        const res = await mp4DurationSeconds(source.url, mp4Opts(opts, url));
        return {
          url,
          title,
          seconds: probeSeconds(res.seconds, "mp4"),
          type: "drmx",
          via: res.via,
          bytesRead: res.bytesRead,
        };
      }
      case "mp4": {
        const res = await mp4DurationSeconds(source.url, mp4Opts(opts, url));
        return {
          url,
          title,
          seconds: probeSeconds(res.seconds, "mp4"),
          type: "mp4",
          via: res.via,
          bytesRead: res.bytesRead,
        };
      }
      case "none":
        return { url, title, seconds: 0, type: "none" };
      case "unknown":
        return { url, title, seconds: null, type: "unknown", error: source.hint };
      default: {
        const _never: never = source;
        return _never;
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { url, title, seconds: null, type: "error", error: msg.slice(0, 150) };
  }
}

/** Build the MP4-probe options: forwarded http opts plus a same-origin Referer. */
function mp4Opts(opts: AnalyzeOptions, lessonUrl: string): HttpOptions {
  const probe: HttpOptions = { ...opts.http, referer: originSlash(lessonUrl) };
  if (opts.signal) probe.signal = opts.signal;
  return probe;
}

// ---------------------------------------------------------------- course

/**
 * Analyse a whole course: fetch and parse the course page, read every lesson's
 * duration with a bounded worker pool, retry transient failures, then aggregate
 * per-section and grand totals into a CourseResult. Cancelling via
 * `opts.signal` rejects with the abort reason — never a partial result.
 */
export async function analyzeCourse(opts: AnalyzeOptions): Promise<CourseResult> {
  const startedAt = new Date().toISOString();
  const log = opts.log ?? ((): void => {});
  const signal = opts.signal;
  if (signal?.aborted) throw abortError(signal);

  const courseUrl = normalizeCourseUrl(opts.courseUrl);
  const slug = slugFromUrl(courseUrl);

  const courseHtml = await withAbort(opts.fetchHtml(courseUrl, signal), signal);
  const outline = parseCourseHtml(courseHtml, courseUrl);
  log(`العثور على ${outline.sections.length} قسماً و${outline.lessonCount} درساً. جاري قراءة المدد ...`);

  // Flat, already-deduplicated lesson list in document order (capped).
  const allUrls: string[] = [];
  for (const section of outline.sections) {
    for (const lessonUrl of section.lessonUrls) allUrls.push(lessonUrl);
  }
  const total = allUrls.length;
  const maxLessons = opts.maxLessons ?? Number.POSITIVE_INFINITY;
  const urls = Number.isFinite(maxLessons) && total > maxLessons ? allUrls.slice(0, maxLessons) : allUrls;
  if (urls.length < total) {
    log(`تحذير: عدد الدروس (${total}) يتجاوز الحد ${maxLessons}؛ سيُفحص ${urls.length} فقط.`);
  }
  if (urls.length === 0) {
    throw new Error("لم يُعثر على دروس — تأكد أنك مسجّل الدخول ومشترك في الكورس");
  }

  const ctx: LessonParseOptions = { courseTitle: outline.title };
  const results = new Map<string, LessonResult>();
  let done = 0;
  await runPool(urls, opts.concurrency, DEFAULT_CONCURRENCY, async (url) => {
    if (signal?.aborted) return;
    results.set(url, await lessonDuration(url, opts, ctx));
    done += 1;
    opts.onProgress?.(done, urls.length);
  });
  if (signal?.aborted) throw abortError(signal);
  if (results.size !== urls.length) {
    throw new Error(`internal error: analysed ${results.size} of ${urls.length} lessons`);
  }

  // Retry rounds for transient failures (network errors, not 'unknown'/'none').
  const needsRetry = (r: LessonResult): boolean =>
    r.type === "error" || (r.seconds === null && r.type !== "unknown" && r.type !== "none");
  const retryRounds = opts.retryRounds ?? DEFAULT_RETRY_ROUNDS;
  for (let round = 1; round <= retryRounds; round += 1) {
    const bad = urls.filter((u) => {
      const r = results.get(u);
      return r !== undefined && needsRetry(r);
    });
    if (bad.length === 0) break;
    log(`إعادة محاولة ${bad.length} درساً فشلت (جولة ${round}) ...`);
    await runPool(bad, opts.retryConcurrency, DEFAULT_RETRY_CONCURRENCY, async (url) => {
      if (signal?.aborted) return;
      results.set(url, await lessonDuration(url, opts, ctx));
    });
    if (signal?.aborted) throw abortError(signal);
  }

  const stillError = urls.filter((u) => results.get(u)?.type === "error");
  if (stillError.length > 0) log(`تعذّر حساب ${stillError.length} درساً نهائياً.`);

  // Aggregate per section (only lessons that were actually analysed).
  const analysed = new Set(urls);
  const sections: SectionResult[] = outline.sections.map((section) => {
    const lessons: LessonResult[] = [];
    for (const lessonUrl of section.lessonUrls) {
      if (!analysed.has(lessonUrl)) continue;
      const r = results.get(lessonUrl);
      if (r) lessons.push(r);
    }
    let seconds = 0;
    let videos = 0;
    for (const l of lessons) {
      if (isCountableVideo(l)) {
        seconds += l.seconds ?? 0;
        videos += 1;
      }
    }
    return { idx: section.idx, title: section.title, lessons, seconds, videos };
  });

  const totals = {
    sections: sections.length,
    lessons: sections.reduce((n, s) => n + s.lessons.length, 0),
    videos: sections.reduce((n, s) => n + s.videos, 0),
    seconds: sections.reduce((n, s) => n + s.seconds, 0),
  };
  const failed = urls.filter((u) => results.get(u)?.type === "error");
  const unknown = urls.filter((u) => results.get(u)?.type === "unknown");
  const finishedAt = new Date().toISOString();

  return { courseUrl, slug, title: outline.title, sections, totals, failed, unknown, startedAt, finishedAt };
}
