#!/usr/bin/env node
// Command-line entry: port of main() from course_duration.py. Borrows a local
// browser session (or takes a raw Cookie header), analyses the course, and
// writes CSV / HTML / JSON reports. Cookie VALUES are never printed: every line
// and every file the CLI writes passes through a redactor first.

import { realpathSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { HttpOptions } from "@course-analyzer/video-probe";
import { fetchText } from "@course-analyzer/video-probe";
import type {
  BorrowOptions,
  BorrowResult,
  BrowserCandidate,
  BrowserId,
  SessionCookie,
} from "@course-analyzer/local-session";
import {
  borrowSession,
  candidateBrowsers,
  cookieDomainSuffix,
  cookieMatchesUrl,
  toCookieHeader,
} from "@course-analyzer/local-session";
import type { AnalyzeOptions, FetchHtml } from "./analyze.js";
import { analyzeCourse } from "./analyze.js";
import { normalizeCourseUrl } from "./parse-course.js";
import { summaryLines, toCsv, toHtml, toJson } from "./report.js";
import {
  cappedFetch,
  cookieHeaderSecrets,
  isSameSiteUrl,
  makeRedactor,
  MAX_HTML_BYTES,
  sanitizeCookieHeader,
  sessionCookieSecrets,
} from "./transport.js";
import type { CourseResult } from "./types.js";

/** Injectable I/O and dependencies so the CLI entry is a thin wrapper. */
export interface CliIo {
  out: (line: string) => void;
  err?: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  fetchImpl?: typeof fetch;
  borrow?: (opts: BorrowOptions) => Promise<BorrowResult>;
  readFile?: (path: string) => Promise<string> | string;
  writeFile?: (path: string, data: string) => Promise<void> | void;
  mkdir?: (dir: string) => Promise<void> | void;
}

type BrowserChoice = "auto" | BrowserId | "none";

interface CliArgs {
  courseUrl: string;
  browser: BrowserChoice;
  cookieHeader?: string;
  cookieFile?: string;
  concurrency?: number;
  maxLessons?: number;
  out: string;
  json: boolean;
  quiet: boolean;
}

const USAGE =
  'استخدم:  cli.js <رابط الكورس> [--browser auto|xvast|chrome|edge|brave|none] ' +
  '[--cookie-header "<Cookie>"] [--cookie-file <path>] [--concurrency 8] ' +
  "[--max-lessons N] [--out <dir>] [--json] [--quiet]";

const BROWSER_CHOICES: ReadonlySet<string> = new Set(["auto", "xvast", "chrome", "edge", "brave", "none"]);

/** Parse a strictly positive integer, or null. */
function parsePositiveInt(v: string): number | null {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/**
 * Parse argv into CliArgs, or return an error message for bad arguments.
 * Accepts both `--opt value` and GNU-style `--opt=value`; an unknown option is
 * reported by its NAME only, so an attached value (e.g. a cookie) is never echoed.
 */
function parseArgs(argv: string[]): { args: CliArgs } | { error: string } {
  let courseUrl: string | undefined;
  let browser: BrowserChoice = "auto";
  let cookieHeader: string | undefined;
  let cookieFile: string | undefined;
  let concurrency: number | undefined;
  let maxLessons: number | undefined;
  let out = "reports";
  let json = false;
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    if (arg === undefined) continue;
    let attached: string | undefined;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 2) {
        attached = arg.slice(eq + 1);
        arg = arg.slice(0, eq);
      }
    }
    const name = arg;
    const takeValue = (): string | { error: string } => {
      if (attached !== undefined) return attached;
      const next = argv[i + 1];
      if (next === undefined) return { error: `القيمة مفقودة للخيار ${name}` };
      i += 1;
      return next;
    };
    const rejectValue = (): { error: string } | null =>
      attached !== undefined ? { error: `الخيار ${name} لا يقبل قيمة` } : null;

    switch (name) {
      case "--browser": {
        const v = takeValue();
        if (typeof v !== "string") return v;
        if (!BROWSER_CHOICES.has(v)) return { error: `متصفّح غير معروف: ${v}` };
        browser = v as BrowserChoice;
        break;
      }
      case "--cookie-header": {
        const v = takeValue();
        if (typeof v !== "string") return v;
        cookieHeader = v;
        break;
      }
      case "--cookie-file": {
        const v = takeValue();
        if (typeof v !== "string") return v;
        cookieFile = v;
        break;
      }
      case "--concurrency": {
        const v = takeValue();
        if (typeof v !== "string") return v;
        const n = parsePositiveInt(v);
        if (n === null) return { error: `قيمة --concurrency غير صالحة: ${v}` };
        concurrency = n;
        break;
      }
      case "--max-lessons": {
        const v = takeValue();
        if (typeof v !== "string") return v;
        const n = parsePositiveInt(v);
        if (n === null) return { error: `قيمة --max-lessons غير صالحة: ${v}` };
        maxLessons = n;
        break;
      }
      case "--out": {
        const v = takeValue();
        if (typeof v !== "string") return v;
        out = v;
        break;
      }
      case "--json": {
        const e = rejectValue();
        if (e) return e;
        json = true;
        break;
      }
      case "--quiet": {
        const e = rejectValue();
        if (e) return e;
        quiet = true;
        break;
      }
      default:
        if (name.startsWith("--")) return { error: `خيار غير معروف: ${name}` };
        if (courseUrl === undefined) courseUrl = name;
        break;
    }
  }

  if (courseUrl === undefined || !courseUrl.includes("http")) {
    return { error: USAGE };
  }
  const args: CliArgs = { courseUrl, browser, out, json, quiet };
  if (cookieHeader !== undefined) args.cookieHeader = cookieHeader;
  if (cookieFile !== undefined) args.cookieFile = cookieFile;
  if (concurrency !== undefined) args.concurrency = concurrency;
  if (maxLessons !== undefined) args.maxLessons = maxLessons;
  return { args };
}

/** Lowercased hostname of a URL, or '' when unparseable. */
function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** A thrown value's message. */
function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Run the course-duration CLI. Returns the process exit code (0 ok, 2 bad args,
 * 1 fatal error). All I/O is injected via `io` so the entry point is a thin shell.
 */
export async function runCli(argv: string[], io: CliIo): Promise<number> {
  // Every string that leaves runCli (console lines, report files) is redacted:
  // cookie values collected below are replaced with '[redacted]'.
  const secrets: string[] = [];
  const redact = makeRedactor(secrets);
  const out = (line: string): void => io.out(redact(line));
  const errSink = io.err;
  const err = (line: string): void => (errSink ? errSink(redact(line)) : io.out(redact(line)));

  const parsed = parseArgs(argv);
  if ("error" in parsed) {
    err(parsed.error);
    return 2;
  }
  const args = parsed.args;
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();

  // In --json mode, human output goes to stderr so stdout is pure JSON.
  const say: (line: string) => void = args.json ? (errSink ? err : (): void => {}) : out;

  const courseHost = hostnameOf(args.courseUrl);
  // A registrable suffix means nothing for an IP literal: use the address itself.
  const suffix = isIP(courseHost) !== 0 ? courseHost : cookieDomainSuffix(args.courseUrl);
  say(`النطاق: ${suffix}`);
  const courseUrl = normalizeCourseUrl(args.courseUrl);

  // ----- session / cookie header -----
  // A raw header (--cookie-header / --cookie-file) is sent as-is to same-site
  // URLs; borrowed browser cookies are matched per request URL (RFC 6265), so a
  // sub-directory WordPress install (cookie path '/academy/') keeps its login.
  let rawCookieHeader = "";
  let borrowed: SessionCookie[] | null = null;
  let hasSession = false;
  try {
    let raw: string | undefined;
    if (args.cookieHeader !== undefined) {
      raw = args.cookieHeader;
    } else if (args.cookieFile !== undefined) {
      const readFile = io.readFile ?? ((p: string): Promise<string> => fsp.readFile(p, "utf8"));
      raw = await readFile(args.cookieFile);
    }
    if (raw !== undefined) {
      secrets.push(...cookieHeaderSecrets(raw));
      const clean = sanitizeCookieHeader(raw);
      secrets.push(...cookieHeaderSecrets(clean.header));
      if (clean.lines > 1) say("تحذير: ترويسة الكوكيز تحتوي أسطراً متعددة — تم دمجها في ترويسة واحدة.");
      if (clean.removedControlChars > 0) say("تحذير: أُزيلت محارف تحكّم من ترويسة الكوكيز.");
      rawCookieHeader = clean.header;
      hasSession = rawCookieHeader !== "";
    } else if (args.browser !== "none") {
      const borrowOpts: BorrowOptions = { url: args.courseUrl, env, log: say };
      if (args.browser !== "auto") {
        const only: BrowserCandidate[] = candidateBrowsers(env).filter((b) => b.id === args.browser);
        borrowOpts.browsers = only;
      }
      const borrow = io.borrow ?? borrowSession;
      const result = await borrow(borrowOpts);
      if (result.ok && result.cookies.length > 0) {
        borrowed = result.cookies;
        secrets.push(...sessionCookieSecrets(result.cookies));
        const applicable = result.cookies.filter((c) => cookieMatchesUrl(c, courseUrl));
        hasSession = applicable.length > 0;
        const loginNames = new Set(result.loggedInCookieNames);
        if (loginNames.size > 0 && !applicable.some((c) => loginNames.has(c.name))) {
          say(
            `تحذير: كوكيز تسجيل الدخول (${loginNames.size}) لا تنطبق على رابط الكورس — تحقّق من البروتوكول (https) والمسار.`,
          );
        }
      }
    }
  } catch (e) {
    say(`  (تعذّر تجهيز الجلسة — ${errorMessage(e).slice(0, 80)})`);
  }
  if (!hasSession) {
    say("تحذير: لم أجد جلسة مسجّلة الدخول — قد لا تظهر الدروس المقيّدة.");
  }

  // ----- transport: cookie-carrying, byte-capped HTML fetcher -----
  const cookieFor = (u: string): string => {
    if (borrowed) return toCookieHeader(borrowed, u);
    return rawCookieHeader && isSameSiteUrl(u, courseHost, suffix) ? rawCookieHeader : "";
  };
  const htmlFetch = cappedFetch(io.fetchImpl ?? fetch, MAX_HTML_BYTES);
  const fetchHtml: FetchHtml = async (u, signal) => {
    const httpOpts: HttpOptions = { fetchImpl: htmlFetch };
    if (signal) httpOpts.signal = signal;
    const cookie = cookieFor(u);
    if (cookie) httpOpts.headers = { Cookie: cookie };
    try {
      return await fetchText(u, httpOpts);
    } catch (e) {
      // The message may echo request headers (undici does): scrub before it can
      // reach a LessonResult.error or the console.
      throw new Error(redact(errorMessage(e)));
    }
  };

  // ----- analyse -----
  say("جلب صفحة الكورس ...");
  const hostCache = new Map<string, string>();
  const envMax = env.MAX_LESSON_VISITS !== undefined ? Number.parseInt(env.MAX_LESSON_VISITS, 10) : NaN;
  const analyzeOpts: AnalyzeOptions = {
    courseUrl: args.courseUrl,
    fetchHtml,
    hostCache,
    log: say,
    onProgress: (done, total) => {
      if (!args.quiet && (done % 10 === 0 || done === total)) say(`  ${done}/${total}`);
    },
    http: io.fetchImpl ? { fetchImpl: io.fetchImpl } : {},
  };
  if (args.concurrency !== undefined) analyzeOpts.concurrency = args.concurrency;
  if (args.maxLessons !== undefined) analyzeOpts.maxLessons = args.maxLessons;
  else if (Number.isFinite(envMax) && envMax >= 1) analyzeOpts.maxLessons = envMax;

  let result: CourseResult;
  try {
    result = await analyzeCourse(analyzeOpts);
  } catch (e) {
    err(`خطأ: ${errorMessage(e)}`);
    return 1;
  }

  for (const line of summaryLines(result)) say(line);

  // ----- write reports -----
  const outDir = resolve(cwd, args.out);
  const csvPath = resolve(outDir, `${result.slug}.csv`);
  const htmlPath = resolve(outDir, `${result.slug}.html`);
  const jsonPath = resolve(outDir, `${result.slug}.json`);
  try {
    const mkdir = io.mkdir ?? (async (d: string): Promise<void> => void (await fsp.mkdir(d, { recursive: true })));
    const writeFile = io.writeFile ?? ((p: string, d: string): Promise<void> => fsp.writeFile(p, d, "utf8"));
    await mkdir(outDir);
    await writeFile(csvPath, redact(toCsv(result)));
    await writeFile(htmlPath, redact(toHtml(result)));
    await writeFile(jsonPath, redact(toJson(result)));
  } catch (e) {
    err(`خطأ في كتابة التقارير: ${errorMessage(e)}`);
    return 1;
  }

  say(`CSV : ${csvPath}`);
  say(`HTML: ${htmlPath}`);
  say(`JSON: ${jsonPath}`);

  if (args.json) out(toJson(result));
  return 0;
}

/**
 * Whether this module is the process entry point. Both sides are compared as
 * real paths, so a symlinked script (npm bin link, junction) still runs.
 */
function isMainModule(): boolean {
  const invoked = process.argv[1];
  if (invoked === undefined) return false;
  try {
    return realpathSync.native(invoked) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// CLI entry: run only when this module is the process entry point.
if (isMainModule()) {
  runCli(process.argv.slice(2), {
    out: (line) => process.stdout.write(line + "\n"),
    err: (line) => process.stderr.write(line + "\n"),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`خطأ غير متوقّع: ${errorMessage(e)}\n`);
      process.exitCode = 1;
    },
  );
}
