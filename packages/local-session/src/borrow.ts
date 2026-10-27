// Borrow an already-logged-in session from a local Chromium-family browser.
// Ports the browser-selection loop of the old main(): iterate browsers (then profiles),
// take the first logged-in candidate immediately, otherwise fall back to the first
// candidate that had any cookies. Errors per candidate are captured, never thrown.
import { Buffer } from 'node:buffer';
import type { BrowserCandidate, BrowserId } from './chromium-paths.js';
import { candidateBrowsers, cookieDbPath, listProfiles } from './chromium-paths.js';
import type { KeyKind } from './local-state.js';
import { readEncryptedKey } from './local-state.js';
import { dpapiUnprotect } from './dpapi.js';
import type { ValuePrefix } from './cookie-crypto.js';
import { decryptCookieValue } from './cookie-crypto.js';
import type { CookieDbCopy, RawCookieRow } from './cookie-db.js';
import { copyCookieDb, readCookieRows } from './cookie-db.js';
import type { SessionCookie } from './cookie-mapping.js';
import { cookieDomainSuffix, toSessionCookie } from './cookie-mapping.js';
import { errMsg, isDirectory, truncate } from './internal.js';

/** Inputs to borrowSession. All of browsers/profiles/unprotect/env are injectable for tests. */
export interface BorrowOptions {
  url: string;
  cookieNames?: string[];
  browsers?: BrowserCandidate[];
  env?: NodeJS.ProcessEnv;
  profiles?: string[];
  unprotect?: (protectedKey: Buffer) => Promise<Buffer>;
  log?: (msg: string) => void;
  nowSeconds?: number;
}

/** The outcome of trying one (browser, profile) candidate. Carries counts, never values. */
export interface BorrowAttempt {
  browser: BrowserId;
  profile: string;
  outcome: 'logged-in' | 'cookies-unconfirmed' | 'no-cookies' | 'no-db' | 'key-unreadable' | 'app-bound' | 'error';
  detail?: string;
  counts?: Record<ValuePrefix, number>;
}

/** The borrowed session (if any) plus the full attempt log. */
export interface BorrowResult {
  ok: boolean;
  unsupported?: 'platform' | 'sqlite';
  browser?: BrowserId;
  profile?: string;
  cookies: SessionCookie[];
  loggedIn: boolean;
  loggedInCookieNames: string[];
  schemaVersion?: number | null;
  attempts: BorrowAttempt[];
}

const DEFAULT_LOGIN_PREFIXES = ['wordpress_logged_in_', 'wordpress_sec_'];

interface KeyEntry {
  key: Buffer | null;
  kind: KeyKind;
  error?: string;
}

interface CandidateEvaluation {
  attempt: BorrowAttempt;
  cookies?: SessionCookie[];
  loggedInCookieNames?: string[];
  schemaVersion?: number | null;
}

/**
 * Try each browser/profile and return the borrowed cookies. Returns ok:false with
 * unsupported='platform' off Windows when no browsers are injected, or 'sqlite' when
 * node:sqlite is missing. Cookie values never appear in attempts or logs.
 */
export async function borrowSession(opts: BorrowOptions): Promise<BorrowResult> {
  const env = opts.env ?? process.env;
  const browsersInjected = opts.browsers !== undefined;
  const browsers = opts.browsers ?? candidateBrowsers(env);
  const loginPrefixes = opts.cookieNames ?? DEFAULT_LOGIN_PREFIXES;
  const unprotect = opts.unprotect ?? ((protectedKey: Buffer): Promise<Buffer> => dpapiUnprotect(protectedKey));
  const log = opts.log ?? ((): void => {});
  const nowSeconds = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const domainSuffix = cookieDomainSuffix(opts.url);

  const attempts: BorrowAttempt[] = [];

  if (process.platform !== 'win32' && !browsersInjected) {
    return emptyResult(attempts, 'platform');
  }

  const keyCache = new Map<string, KeyEntry>();
  let fallback: { browser: BrowserCandidate; profile: string; cookies: SessionCookie[]; schemaVersion: number | null } | null =
    null;

  try {
    for (const browser of browsers) {
      if (!isDirectory(browser.userDataDir)) continue;
      const profiles = opts.profiles ?? listProfiles(browser.userDataDir);
      for (const profile of profiles) {
        const evaluation = await evaluateCandidate(
          browser,
          profile,
          domainSuffix,
          loginPrefixes,
          nowSeconds,
          keyCache,
          unprotect,
        );
        attempts.push(evaluation.attempt);

        if (evaluation.attempt.outcome === 'logged-in') {
          log(`الجلسة: مسجّلة الدخول عبر ${browser.name} ✓`);
          return {
            ok: true,
            browser: browser.id,
            profile,
            cookies: evaluation.cookies ?? [],
            loggedIn: true,
            loggedInCookieNames: evaluation.loggedInCookieNames ?? [],
            schemaVersion: evaluation.schemaVersion ?? null,
            attempts,
          };
        }

        if (evaluation.attempt.outcome === 'cookies-unconfirmed' && fallback === null) {
          fallback = {
            browser,
            profile,
            cookies: evaluation.cookies ?? [],
            schemaVersion: evaluation.schemaVersion ?? null,
          };
          log(`الجلسة: كوكيز ${browser.name} (بدون تأكيد تسجيل دخول)`);
        } else if (evaluation.attempt.detail !== undefined) {
          log(`  (${browser.name}: تعذّر قراءة الكوكيز — ${evaluation.attempt.detail})`);
        }
      }
    }
  } catch (err) {
    if (isSqliteUnavailable(err)) return emptyResult(attempts, 'sqlite');
    throw err;
  }

  if (fallback !== null) {
    return {
      ok: true,
      browser: fallback.browser.id,
      profile: fallback.profile,
      cookies: fallback.cookies,
      loggedIn: false,
      loggedInCookieNames: [],
      schemaVersion: fallback.schemaVersion,
      attempts,
    };
  }

  return { ok: false, cookies: [], loggedIn: false, loggedInCookieNames: [], attempts };
}

async function evaluateCandidate(
  browser: BrowserCandidate,
  profile: string,
  domainSuffix: string,
  loginPrefixes: string[],
  nowSeconds: number,
  keyCache: Map<string, KeyEntry>,
  unprotect: (protectedKey: Buffer) => Promise<Buffer>,
): Promise<CandidateEvaluation> {
  const dbPath = cookieDbPath(browser.userDataDir, profile);
  if (dbPath === null) {
    return { attempt: { browser: browser.id, profile, outcome: 'no-db' } };
  }

  let keyEntry = keyCache.get(browser.userDataDir);
  if (keyEntry === undefined) {
    keyEntry = await resolveKey(browser.userDataDir, unprotect);
    keyCache.set(browser.userDataDir, keyEntry);
  }
  if (keyEntry.kind === 'app-bound' && keyEntry.key === null) {
    const base: BorrowAttempt = { browser: browser.id, profile, outcome: 'app-bound' };
    if (keyEntry.error !== undefined) base.detail = truncate(keyEntry.error);
    return { attempt: base };
  }
  if (keyEntry.key === null) {
    const base: BorrowAttempt = { browser: browser.id, profile, outcome: 'key-unreadable' };
    if (keyEntry.error !== undefined) base.detail = truncate(keyEntry.error);
    return { attempt: base };
  }
  const key = keyEntry.key;

  let copy: CookieDbCopy;
  try {
    copy = copyCookieDb(dbPath);
  } catch (err) {
    return { attempt: { browser: browser.id, profile, outcome: 'error', detail: truncate(errMsg(err)) } };
  }

  let read: { rows: RawCookieRow[]; schemaVersion: number | null };
  try {
    read = readCookieRows(copy.copyPath, domainSuffix);
  } catch (err) {
    copy.cleanup();
    if (isSqliteUnavailable(err)) throw err;
    return { attempt: { browser: browser.id, profile, outcome: 'error', detail: truncate(errMsg(err)) } };
  }
  copy.cleanup();

  const counts: Record<ValuePrefix, number> = {
    v10: 0,
    v11: 0,
    v20: 0,
    'legacy-dpapi': 0,
    plain: 0,
    empty: 0,
  };
  const cookies: SessionCookie[] = [];
  const loggedInCookieNames: string[] = [];

  for (const row of read.rows) {
    const decrypted = decryptCookieValue(row.encryptedValue, row.value, key, {
      schemaVersion: read.schemaVersion,
      hostKey: row.hostKey,
    });
    counts[decrypted.prefix] += 1;
    if (!decrypted.ok) continue;
    const cookie = toSessionCookie(row, decrypted.value, nowSeconds);
    if (cookie === null) continue;
    cookies.push(cookie);
    if (loginPrefixes.some((prefix) => cookie.name.startsWith(prefix))) {
      loggedInCookieNames.push(cookie.name);
    }
  }

  if (cookies.length === 0) {
    return { attempt: { browser: browser.id, profile, outcome: 'no-cookies', counts } };
  }

  const loggedIn = loggedInCookieNames.length > 0;
  return {
    attempt: {
      browser: browser.id,
      profile,
      outcome: loggedIn ? 'logged-in' : 'cookies-unconfirmed',
      counts,
    },
    cookies,
    loggedInCookieNames,
    schemaVersion: read.schemaVersion,
  };
}

async function resolveKey(
  userDataDir: string,
  unprotect: (protectedKey: Buffer) => Promise<Buffer>,
): Promise<KeyEntry> {
  let info;
  try {
    info = readEncryptedKey(userDataDir);
  } catch (err) {
    return { key: null, kind: 'unknown', error: errMsg(err) };
  }
  if (info.kind === 'app-bound') {
    return { key: null, kind: 'app-bound', error: 'app-bound key (Chrome 127+); cannot unprotect outside the browser' };
  }
  if (info.kind === 'dpapi') {
    try {
      return { key: await unprotect(info.protectedKey), kind: 'dpapi' };
    } catch (err) {
      return { key: null, kind: 'dpapi', error: errMsg(err) };
    }
  }
  return { key: null, kind: 'unknown', error: 'unrecognised os_crypt.encrypted_key format' };
}

function isSqliteUnavailable(err: unknown): boolean {
  return err instanceof Error && err.message.includes('node:sqlite');
}

function emptyResult(attempts: BorrowAttempt[], unsupported: 'platform' | 'sqlite'): BorrowResult {
  return { ok: false, unsupported, cookies: [], loggedIn: false, loggedInCookieNames: [], attempts };
}
