// Test-only helpers: build a Chromium v24-shaped cookie DB and a fake User Data dir.
// Used by the package's own tests to exercise decryption/borrowing on Linux without a
// real browser. Not part of the public runtime surface.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { Buffer } from 'node:buffer';
import type { DatabaseSync as DatabaseSyncCtor } from 'node:sqlite';

/** Which encryption scheme to store a builder cookie under. */
export type BuilderPrefix = 'v10' | 'v20' | 'plain';

/** One cookie to write into a fake cookie DB. */
export interface BuilderCookie {
  hostKey: string;
  name: string;
  value: string;
  path?: string;
  expiresUtc?: bigint;
  isSecure?: boolean;
  isHttpOnly?: boolean;
  sameSite?: number;
  prefix?: BuilderPrefix;
}

/** Options for createChromiumCookieDb. */
export interface CreateCookieDbOptions {
  schemaVersion: number;
  key: Buffer;
  cookies: BuilderCookie[];
}

interface SqliteModule {
  DatabaseSync: typeof DatabaseSyncCtor;
}

// A far-future Chromium expires_utc (~year 2044) so cookies are not treated as expired.
const DEFAULT_EXPIRES_UTC = 14_000_000_000_000_000n;
const DEFAULT_TIME_UTC = 13_300_000_000_000_000n;

function loadSqlite(): SqliteModule {
  return createRequire(import.meta.url)('node:sqlite') as SqliteModule;
}

/** Build a Chromium-v24-shaped cookie SQLite DB at `dbPath` with the given cookies. */
export function createChromiumCookieDb(dbPath: string, opts: CreateCookieDbOptions): void {
  mkdirSync(dirname(dbPath), { recursive: true });
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('CREATE TABLE meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR)');
    db.exec(
      'CREATE TABLE cookies (' +
        'creation_utc INTEGER NOT NULL,' +
        'host_key TEXT NOT NULL,' +
        'top_frame_site_key TEXT NOT NULL,' +
        'name TEXT NOT NULL,' +
        'value TEXT NOT NULL,' +
        'encrypted_value BLOB NOT NULL,' +
        'path TEXT NOT NULL,' +
        'expires_utc INTEGER NOT NULL,' +
        'is_secure INTEGER NOT NULL,' +
        'is_httponly INTEGER NOT NULL,' +
        'last_access_utc INTEGER NOT NULL,' +
        'has_expires INTEGER NOT NULL,' +
        'is_persistent INTEGER NOT NULL,' +
        'priority INTEGER NOT NULL,' +
        'samesite INTEGER NOT NULL,' +
        'source_scheme INTEGER NOT NULL,' +
        'source_port INTEGER NOT NULL,' +
        'last_update_utc INTEGER NOT NULL,' +
        'source_type INTEGER NOT NULL,' +
        'has_cross_site_ancestor INTEGER NOT NULL)',
    );

    const meta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    meta.run('version', String(opts.schemaVersion));
    meta.run('last_compatible_version', String(opts.schemaVersion));

    const insert = db.prepare(
      'INSERT INTO cookies (' +
        'creation_utc, host_key, top_frame_site_key, name, value, encrypted_value, path, expires_utc,' +
        'is_secure, is_httponly, last_access_utc, has_expires, is_persistent, priority, samesite,' +
        'source_scheme, source_port, last_update_utc, source_type, has_cross_site_ancestor' +
        ') VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    );

    for (const cookie of opts.cookies) {
      const prefix: BuilderPrefix = cookie.prefix ?? 'v10';
      let encryptedValue: Buffer;
      let valueColumn: string;
      if (prefix === 'plain') {
        encryptedValue = Buffer.alloc(0);
        valueColumn = cookie.value;
      } else if (prefix === 'v20') {
        encryptedValue = Buffer.concat([Buffer.from('v20'), randomBytes(32)]);
        valueColumn = '';
      } else {
        encryptedValue = encryptV10(opts.key, cookie.hostKey, cookie.value, opts.schemaVersion);
        valueColumn = '';
      }

      const expires = cookie.expiresUtc ?? DEFAULT_EXPIRES_UTC;
      const hasExpires = expires === 0n ? 0 : 1;
      insert.run(
        DEFAULT_TIME_UTC,
        cookie.hostKey,
        '',
        cookie.name,
        valueColumn,
        encryptedValue,
        cookie.path ?? '/',
        expires,
        cookie.isSecure ?? true ? 1 : 0,
        cookie.isHttpOnly ?? true ? 1 : 0,
        DEFAULT_TIME_UTC,
        hasExpires,
        hasExpires,
        1,
        cookie.sameSite ?? 1,
        2,
        443,
        DEFAULT_TIME_UTC,
        0,
        0,
      );
    }
  } finally {
    db.close();
  }
}

/** Options for createFakeUserDataDir. */
export interface FakeUserDataDirOptions {
  userDataDir: string;
  /** Raw protected-key bytes stored (base64 of 'DPAPI' + these) as os_crypt.encrypted_key. */
  protectedKey?: Buffer;
  /** Real AES key used to encrypt v10 cookies (defaults to protectedKey). */
  key?: Buffer;
  profiles?: string[];
  /** Add os_crypt.app_bound_encrypted_key (Chrome 127+). */
  appBound?: boolean;
  /** Omit os_crypt.encrypted_key entirely (simulates an app-bound-only Local State). */
  omitDpapiKey?: boolean;
  schemaVersion?: number;
  cookiesByProfile?: Record<string, BuilderCookie[]>;
  cookieFileName?: 'Network/Cookies' | 'Cookies';
}

/**
 * Create a fake Chromium User Data directory on disk: a Local State file plus per-profile
 * cookie DBs. The protected key maps to the real AES key via the test's injected unprotect.
 */
export function createFakeUserDataDir(opts: FakeUserDataDirOptions): void {
  const profiles = opts.profiles ?? ['Default'];
  const protectedKey = opts.protectedKey ?? opts.key ?? randomBytes(32);
  const realKey = opts.key ?? protectedKey;
  const schemaVersion = opts.schemaVersion ?? 24;

  mkdirSync(opts.userDataDir, { recursive: true });

  const osCrypt: Record<string, string> = {};
  if (!opts.omitDpapiKey) {
    osCrypt['encrypted_key'] = Buffer.concat([Buffer.from('DPAPI'), protectedKey]).toString('base64');
  }
  if (opts.appBound) {
    osCrypt['app_bound_encrypted_key'] = Buffer.concat([Buffer.from('APPB'), randomBytes(32)]).toString('base64');
  }
  const infoCache: Record<string, { name: string }> = {};
  for (const p of profiles) infoCache[p] = { name: p };
  const localState = { os_crypt: osCrypt, profile: { info_cache: infoCache } };
  writeFileSync(join(opts.userDataDir, 'Local State'), JSON.stringify(localState), 'utf-8');

  const fileName = opts.cookieFileName ?? 'Network/Cookies';
  for (const profile of profiles) {
    mkdirSync(join(opts.userDataDir, profile), { recursive: true });
    const cookies = opts.cookiesByProfile?.[profile];
    if (cookies === undefined) continue;
    const dbPath = join(opts.userDataDir, profile, ...fileName.split('/'));
    createChromiumCookieDb(dbPath, { schemaVersion, key: realKey, cookies });
  }
}

/** Compute SHA-256 of a host key (the v24 plaintext prefix) — exposed for tests. */
export function sha256Host(hostKey: string): Buffer {
  return createHash('sha256').update(hostKey).digest();
}

function encryptV10(key: Buffer, hostKey: string, value: string, schemaVersion: number): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const prefix = schemaVersion >= 24 ? sha256Host(hostKey) : Buffer.alloc(0);
  const ciphertext = Buffer.concat([cipher.update(Buffer.concat([prefix, Buffer.from(value, 'utf8')])), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('v10'), nonce, ciphertext, tag]);
}
