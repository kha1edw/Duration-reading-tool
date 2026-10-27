import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { copyCookieDb, readCookieRows } from './cookie-db.js';
import { createChromiumCookieDb } from './test-utils/cookie-db-builder.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'db-test-'));
}

test('readCookieRows reads schema version, BigInt expiry, and the LIKE domain filter', () => {
  const dir = tmp();
  try {
    const key = randomBytes(32);
    const dbPath = join(dir, 'Cookies');
    createChromiumCookieDb(dbPath, {
      schemaVersion: 24,
      key,
      cookies: [
        { hostKey: '.theh2academy.com', name: 'a', value: 'x', expiresUtc: 13_400_000_000_000_000n },
        { hostKey: 'students.theh2academy.com', name: 'b', value: 'y' },
        { hostKey: '.other-domain.com', name: 'c', value: 'z' },
      ],
    });
    const copy = copyCookieDb(dbPath);
    try {
      const { rows, schemaVersion } = readCookieRows(copy.copyPath, 'theh2academy.com');
      assert.equal(schemaVersion, 24);
      // Only the two theh2academy hosts match '%theh2academy.com'.
      assert.equal(rows.length, 2);
      const names = rows.map((r) => r.name).sort();
      assert.deepEqual(names, ['a', 'b']);
      const a = rows.find((r) => r.name === 'a');
      assert.equal(typeof a?.expiresUtc, 'bigint');
      assert.equal(a?.expiresUtc, 13_400_000_000_000_000n);
      assert.ok(a?.encryptedValue instanceof Buffer);
      assert.equal(a?.encryptedValue.subarray(0, 3).toString('latin1'), 'v10');
    } finally {
      copy.cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readCookieRows maps secure/httponly/samesite correctly', () => {
  const dir = tmp();
  try {
    const dbPath = join(dir, 'Cookies');
    createChromiumCookieDb(dbPath, {
      schemaVersion: 24,
      key: randomBytes(32),
      cookies: [
        { hostKey: '.theh2academy.com', name: 'secure-strict', value: 'x', isSecure: true, isHttpOnly: false, sameSite: 2 },
        { hostKey: '.theh2academy.com', name: 'insecure-none', value: 'y', isSecure: false, isHttpOnly: true, sameSite: 0 },
      ],
    });
    const copy = copyCookieDb(dbPath);
    try {
      const { rows } = readCookieRows(copy.copyPath, 'theh2academy.com');
      const strict = rows.find((r) => r.name === 'secure-strict');
      assert.equal(strict?.isSecure, true);
      assert.equal(strict?.isHttpOnly, false);
      assert.equal(strict?.sameSite, 2);
      const none = rows.find((r) => r.name === 'insecure-none');
      assert.equal(none?.isSecure, false);
      assert.equal(none?.isHttpOnly, true);
      assert.equal(none?.sameSite, 0);
    } finally {
      copy.cleanup();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('copyCookieDb also copies a -wal sidecar and cleanup removes the temp dir', () => {
  const dir = tmp();
  try {
    const dbPath = join(dir, 'Cookies');
    createChromiumCookieDb(dbPath, { schemaVersion: 24, key: randomBytes(32), cookies: [] });
    writeFileSync(dbPath + '-wal', 'wal-bytes');
    const copy = copyCookieDb(dbPath);
    const walCopy = copy.copyPath + '-wal';
    assert.ok(copy.copyPath.endsWith('Cookies'));
    assert.equal(readFileSync(walCopy, 'utf-8'), 'wal-bytes');
    copy.cleanup();
    assert.equal(existsSync(copy.copyPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('copyCookieDb removes its temp dir when the source DB cannot be copied', () => {
  const dir = tmp();
  try {
    const tmpDir = join(dir, 'tmp');
    mkdirSync(tmpDir);
    assert.throws(() => copyCookieDb(join(dir, 'does-not-exist'), tmpDir));
    assert.deepEqual(readdirSync(tmpDir), [], 'no cdur-ck-* dir may be left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('copyCookieDb removes the partial DB copy when a sidecar copy fails', () => {
  const dir = tmp();
  try {
    const tmpDir = join(dir, 'tmp');
    mkdirSync(tmpDir);
    const dbPath = join(dir, 'Cookies');
    createChromiumCookieDb(dbPath, { schemaVersion: 24, key: randomBytes(32), cookies: [] });
    // A directory where the -wal sidecar should be makes copyFileSync fail after the main DB copied.
    mkdirSync(dbPath + '-wal');
    assert.throws(() => copyCookieDb(dbPath, tmpDir));
    assert.deepEqual(readdirSync(tmpDir), [], 'the orphaned DB copy must be removed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
