#!/usr/bin/env node
// Diagnostic CLI: report what this host can read about local browser sessions.
// Prints platform/Node/sqlite status and, per browser candidate, key/cookie details.
// NEVER prints cookie values — only names, counts, and value lengths. Always exits 0.
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { BrowserCandidate, BrowserId } from './chromium-paths.js';
import { candidateBrowsers, cookieDbPath, listProfiles } from './chromium-paths.js';
import type { KeyKind } from './local-state.js';
import { readEncryptedKey } from './local-state.js';
import { dpapiUnprotect } from './dpapi.js';
import type { ValuePrefix } from './cookie-crypto.js';
import { decryptCookieValue } from './cookie-crypto.js';
import type { CookieDbCopy } from './cookie-db.js';
import { copyCookieDb, readCookieRows } from './cookie-db.js';
import type { CdpProbe } from './cdp.js';
import { probeCdp } from './cdp.js';
import { errMsg, isDirectory, truncate } from './internal.js';

/** Injectable I/O and dependencies for runDiagnose (so the CLI entry is a thin wrapper). */
export interface DiagnoseIo {
  out: (line: string) => void;
  env?: NodeJS.ProcessEnv;
  browsers?: BrowserCandidate[];
  unprotect?: (protectedKey: Buffer) => Promise<Buffer>;
  fetchImpl?: typeof fetch;
  nowSeconds?: number;
  /** Directory for the temporary cookie-DB copies (default os.tmpdir()). */
  tmpDir?: string;
}

interface DiagnoseSample {
  name: string;
  valueLength: number;
}

interface DiagnoseProfileReport {
  profile: string;
  dbPath: string | null;
  schemaVersion: number | null;
  rows: number;
  histogram: Record<ValuePrefix, number>;
  loginCookieNames: string[];
  sample: DiagnoseSample | null;
  error?: string;
}

interface DiagnoseBrowserReport {
  id: BrowserId;
  name: string;
  userDataDir: string;
  exists: boolean;
  keyKind: KeyKind | null;
  hasAppBoundKey: boolean;
  dpapiOk: boolean | null;
  keyLength: number | null;
  keyError?: string;
  profiles: DiagnoseProfileReport[];
  error?: string;
}

/** The full machine-readable diagnostic report (no cookie values anywhere). */
export interface DiagnoseReport {
  platform: string;
  nodeVersion: string;
  sqliteAvailable: boolean;
  domain: string;
  browsers: DiagnoseBrowserReport[];
  cdp?: CdpProbe;
}

const LOGIN_PREFIXES = ['wordpress_logged_in_', 'wordpress_sec_'];

/**
 * Run the diagnostic report. Parses argv ([domain] [--cdp URL] [--json]), writes the report
 * via io.out, and always resolves to exit code 0. Each section catches its own errors.
 */
export async function runDiagnose(argv: string[], io: DiagnoseIo): Promise<number> {
  const { domain, cdpUrl, json } = parseArgs(argv);
  const env = io.env ?? process.env;
  const browsers = io.browsers ?? candidateBrowsers(env);
  const unprotect = io.unprotect ?? ((protectedKey: Buffer): Promise<Buffer> => dpapiUnprotect(protectedKey));
  const nowSeconds = io.nowSeconds ?? Math.floor(Date.now() / 1000);

  const report: DiagnoseReport = {
    platform: process.platform,
    nodeVersion: process.version,
    sqliteAvailable: detectSqlite(),
    domain,
    browsers: [],
  };

  for (const browser of browsers) {
    try {
      report.browsers.push(await diagnoseBrowser(browser, domain, unprotect, nowSeconds, io.tmpDir));
    } catch (err) {
      // Belt and braces: a browser section must never take the whole report down.
      report.browsers.push(emptyBrowserReport(browser, truncate(errMsg(err))));
    }
  }

  if (cdpUrl !== undefined) {
    try {
      report.cdp = await probeCdp(cdpUrl, io.fetchImpl !== undefined ? { fetchImpl: io.fetchImpl } : {});
    } catch (err) {
      report.cdp = { ok: false, error: truncate(errMsg(err)) };
    }
  }

  if (json) {
    io.out(JSON.stringify(report, null, 2));
  } else {
    for (const line of renderReport(report)) io.out(line);
  }
  return 0;
}

async function diagnoseBrowser(
  browser: BrowserCandidate,
  domain: string,
  unprotect: (protectedKey: Buffer) => Promise<Buffer>,
  nowSeconds: number,
  tmpDir: string | undefined,
): Promise<DiagnoseBrowserReport> {
  const result = emptyBrowserReport(browser);
  if (!result.exists) return result;

  let key: Buffer | null = null;
  try {
    const info = readEncryptedKey(browser.userDataDir);
    result.keyKind = info.kind;
    result.hasAppBoundKey = info.hasAppBoundKey;
    if (info.kind === 'dpapi') {
      try {
        key = await unprotect(info.protectedKey);
        result.dpapiOk = true;
        result.keyLength = key.length;
      } catch (err) {
        result.dpapiOk = false;
        result.keyError = truncate(errMsg(err));
      }
    }
  } catch (err) {
    result.keyError = truncate(errMsg(err));
  }

  let profiles: string[];
  try {
    profiles = listProfiles(browser.userDataDir);
  } catch (err) {
    result.error = truncate(errMsg(err));
    return result;
  }

  for (const profile of profiles) {
    result.profiles.push(diagnoseProfile(browser, profile, domain, key, nowSeconds, tmpDir));
  }
  return result;
}

function emptyBrowserReport(browser: BrowserCandidate, error?: string): DiagnoseBrowserReport {
  const result: DiagnoseBrowserReport = {
    id: browser.id,
    name: browser.name,
    userDataDir: browser.userDataDir,
    exists: isDirectory(browser.userDataDir),
    keyKind: null,
    hasAppBoundKey: false,
    dpapiOk: null,
    keyLength: null,
    profiles: [],
  };
  if (error !== undefined) result.error = error;
  return result;
}

function diagnoseProfile(
  browser: BrowserCandidate,
  profile: string,
  domain: string,
  key: Buffer | null,
  nowSeconds: number,
  tmpDir: string | undefined,
): DiagnoseProfileReport {
  const report: DiagnoseProfileReport = {
    profile,
    dbPath: null,
    schemaVersion: null,
    rows: 0,
    histogram: { v10: 0, v11: 0, v20: 0, 'legacy-dpapi': 0, plain: 0, empty: 0 },
    loginCookieNames: [],
    sample: null,
  };
  const dbPath = cookieDbPath(browser.userDataDir, profile);
  if (dbPath === null) return report;
  report.dbPath = dbPath;

  let copy: CookieDbCopy | undefined;
  try {
    copy = copyCookieDb(dbPath, tmpDir);
    const { rows, schemaVersion } = readCookieRows(copy.copyPath, domain);
    report.schemaVersion = schemaVersion;
    report.rows = rows.length;
    const decryptKey = key ?? Buffer.alloc(0);
    for (const row of rows) {
      const decrypted = decryptCookieValue(row.encryptedValue, row.value, decryptKey, {
        schemaVersion,
        hostKey: row.hostKey,
      });
      report.histogram[decrypted.prefix] += 1;
      if (!decrypted.ok) continue;
      const fresh = isFresh(row.expiresUtc, nowSeconds);
      if (fresh && LOGIN_PREFIXES.some((prefix) => row.name.startsWith(prefix))) {
        report.loginCookieNames.push(row.name);
      }
      if (report.sample === null) {
        report.sample = { name: row.name, valueLength: decrypted.value.length };
      }
    }
  } catch (err) {
    report.error = truncate(errMsg(err));
  } finally {
    copy?.cleanup();
  }
  return report;
}

function isFresh(expiresUtc: bigint, nowSeconds: number): boolean {
  if (expiresUtc === 0n) return true;
  const unix = Number(expiresUtc / 1_000_000n) - 11644473600;
  return unix > nowSeconds;
}

function detectSqlite(): boolean {
  try {
    createRequire(import.meta.url)('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv: string[]): { domain: string; cdpUrl?: string; json: boolean } {
  let domain = 'theh2academy.com';
  let cdpUrl: string | undefined;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === '--json') {
      json = true;
    } else if (arg === '--cdp') {
      const next = argv[i + 1];
      if (next !== undefined) {
        cdpUrl = next;
        i += 1;
      }
    } else if (!arg.startsWith('--')) {
      domain = arg;
    }
  }
  return cdpUrl !== undefined ? { domain, cdpUrl, json } : { domain, json };
}

function renderReport(report: DiagnoseReport): string[] {
  const lines: string[] = [];
  lines.push(`المنصّة (platform): ${report.platform}`);
  lines.push(`Node: ${report.nodeVersion}`);
  lines.push(`node:sqlite: ${report.sqliteAvailable ? 'متوفر (available)' : 'غير متوفر (unavailable)'}`);
  lines.push(`النطاق (domain): ${report.domain}`);
  lines.push('');

  for (const browser of report.browsers) {
    lines.push(`[${browser.name}] ${browser.userDataDir}`);
    lines.push(`  موجود (exists): ${browser.exists ? 'نعم (yes)' : 'لا (no)'}`);
    if (!browser.exists) {
      if (browser.error !== undefined) lines.push(`  خطأ (error): ${browser.error}`);
      lines.push('');
      continue;
    }
    const kind = browser.keyKind ?? 'unknown';
    lines.push(`  مفتاح Local State (key kind): ${kind} · app-bound key: ${browser.hasAppBoundKey ? 'نعم' : 'لا'}`);
    if (browser.keyError !== undefined) {
      lines.push(`  خطأ المفتاح (key error): ${browser.keyError}`);
    } else if (browser.dpapiOk === true) {
      lines.push(`  DPAPI unprotect: نجح (ok) · طول المفتاح (key length): ${browser.keyLength ?? 0} bytes`);
    } else if (browser.dpapiOk === false) {
      lines.push('  DPAPI unprotect: فشل (failed)');
    }
    if (browser.error !== undefined) lines.push(`  خطأ (error): ${browser.error}`);

    for (const profile of browser.profiles) {
      lines.push(`  [${profile.profile}] ${profile.dbPath ?? 'لا يوجد ملف كوكيز (no cookie DB)'}`);
      if (profile.dbPath === null) continue;
      if (profile.error !== undefined) {
        lines.push(`    خطأ (error): ${profile.error}`);
        continue;
      }
      lines.push(`    schema version: ${profile.schemaVersion ?? 'غير معروف (unknown)'}`);
      lines.push(`    صفوف الكوكيز (rows): ${profile.rows}`);
      lines.push(`    histogram: ${renderHistogram(profile.histogram)}`);
      lines.push(
        `    كوكيز الدخول (login cookies): ${
          profile.loginCookieNames.length > 0 ? profile.loginCookieNames.join(', ') : '—'
        }`,
      );
      lines.push(
        `    decrypt sample: ${
          profile.sample !== null
            ? `${profile.sample.name} (value length ${profile.sample.valueLength}) ✓`
            : '—'
        }`,
      );
    }
    lines.push('');
  }

  if (report.cdp !== undefined) {
    lines.push('CDP /json/version:');
    if (report.cdp.ok) {
      lines.push(`  ok · browser: ${report.cdp.browser ?? '?'} · protocol: ${report.cdp.protocolVersion ?? '?'}`);
      lines.push(`  webSocketDebuggerUrl: ${report.cdp.webSocketDebuggerUrl !== undefined ? 'موجود (present)' : '—'}`);
    } else {
      lines.push(`  غير متاح (unavailable): ${report.cdp.error ?? 'unknown'}`);
    }
  }

  return lines;
}

function renderHistogram(histogram: Record<ValuePrefix, number>): string {
  const order: ValuePrefix[] = ['v10', 'v11', 'v20', 'legacy-dpapi', 'plain', 'empty'];
  return order.map((prefix) => `${prefix}=${histogram[prefix]}`).join(' ');
}

// CLI entry: run only when this module is the process entry point.
const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(invokedPath).href) {
  void runDiagnose(process.argv.slice(2), { out: (line) => process.stdout.write(line + '\n') })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      // The report is best-effort and always exits 0: print the failure instead of crashing.
      process.stderr.write(`خطأ (error): ${errMsg(err)}\n`);
      process.exitCode = 0;
    });
}
