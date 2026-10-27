// Copy a locked cookie database and read its rows via node:sqlite.
// Ports _copy_locked() and the SELECT in load_cookies(), plus the meta.version read.
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { Buffer } from 'node:buffer';
import type { DatabaseSync as DatabaseSyncCtor, SQLOutputValue } from 'node:sqlite';

/** One decrypted-pending cookie row as read from the Chromium cookie store. */
export interface RawCookieRow {
  hostKey: string;
  name: string;
  encryptedValue: Buffer;
  value: string;
  path: string;
  expiresUtc: bigint;
  isSecure: boolean;
  isHttpOnly: boolean;
  sameSite: number;
}

/** A temporary copy of a cookie DB; cleanup() removes the whole temp directory. */
export interface CookieDbCopy {
  copyPath: string;
  cleanup(): void;
}

interface SqliteModule {
  DatabaseSync: typeof DatabaseSyncCtor;
}

/**
 * Copy a (possibly browser-locked) cookie DB and its -wal/-journal sidecars into a fresh
 * temp directory so it can be opened read-only. Always call cleanup() in a finally block.
 */
export function copyCookieDb(dbPath: string, tmpDir?: string): CookieDbCopy {
  const dir = mkdtempSync(join(tmpDir ?? tmpdir(), 'cdur-ck-'));
  const dest = join(dir, 'Cookies');
  const cleanup = (): void => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  };
  try {
    copyFileSync(dbPath, dest);
    for (const suffix of ['-wal', '-journal']) {
      const sidecar = dbPath + suffix;
      if (existsSync(sidecar)) copyFileSync(sidecar, dest + suffix);
    }
  } catch (err) {
    // No handle is returned when a copy fails, so no caller could ever call cleanup():
    // remove the temp dir (and any partial DB copy inside it) before propagating the error.
    cleanup();
    throw err;
  }
  return { copyPath: dest, cleanup };
}

/**
 * Read cookie rows for a domain suffix from a cookie DB copy, plus the schema version.
 * Opens read-only with BigInt times; throws a localized error when node:sqlite is unavailable.
 */
export function readCookieRows(
  copyPath: string,
  domainSuffix: string,
): { rows: RawCookieRow[]; schemaVersion: number | null } {
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(copyPath, { readOnly: true, readBigInts: true });
  try {
    let schemaVersion: number | null = null;
    try {
      const metaRow = db.prepare("SELECT value FROM meta WHERE key='version'").get();
      if (metaRow !== undefined) {
        const n = asNumber(metaRow['value']);
        schemaVersion = n > 0 ? n : null;
      }
    } catch {
      schemaVersion = null;
    }

    const stmt = db.prepare(
      "SELECT host_key,name,encrypted_value,value,path,expires_utc,is_secure,is_httponly,samesite " +
        "FROM cookies WHERE host_key LIKE '%'||?",
    );
    const rows: RawCookieRow[] = [];
    for (const row of stmt.all(domainSuffix)) {
      rows.push({
        hostKey: asString(row['host_key']),
        name: asString(row['name']),
        encryptedValue: asBuffer(row['encrypted_value']),
        value: asString(row['value']),
        path: asString(row['path']),
        expiresUtc: asBigInt(row['expires_utc']),
        isSecure: asBigInt(row['is_secure']) !== 0n,
        isHttpOnly: asBigInt(row['is_httponly']) !== 0n,
        sameSite: asNumber(row['samesite']),
      });
    }
    return { rows, schemaVersion };
  } finally {
    db.close();
  }
}

// Lazily require node:sqlite so the whole package still loads on Node builds without it.
function loadSqlite(): SqliteModule {
  const req = createRequire(import.meta.url);
  try {
    return req('node:sqlite') as SqliteModule;
  } catch (err) {
    if (isUnknownBuiltin(err)) {
      throw new Error('node:sqlite غير متوفر — يتطلّب Node 22.13 أو أحدث');
    }
    throw err;
  }
}

function isUnknownBuiltin(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ERR_UNKNOWN_BUILTIN_MODULE'
  );
}

function asString(v: SQLOutputValue | undefined): string {
  return typeof v === 'string' ? v : '';
}

function asBuffer(v: SQLOutputValue | undefined): Buffer {
  return v instanceof Uint8Array ? Buffer.from(v) : Buffer.alloc(0);
}

function asBigInt(v: SQLOutputValue | undefined): bigint {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number') return BigInt(Math.trunc(v));
  if (typeof v === 'string' && v.length > 0) {
    try {
      return BigInt(v);
    } catch {
      return 0n;
    }
  }
  return 0n;
}

function asNumber(v: SQLOutputValue | undefined): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && v.length > 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}
