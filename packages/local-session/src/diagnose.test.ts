import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import type { BrowserCandidate } from './chromium-paths.js';
import { runDiagnose } from './diagnose.js';
import { createFakeUserDataDir } from './test-utils/cookie-db-builder.js';

const SECRET = 'SUPER-SECRET-COOKIE-VALUE-123';

function withFakeBrowser(
  fn: (browsers: BrowserCandidate[], unprotect: (pk: Buffer) => Promise<Buffer>) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'diag-test-'));
  const key = randomBytes(32);
  const userDataDir = join(dir, 'Xvast', 'User Data');
  createFakeUserDataDir({
    userDataDir,
    key,
    cookiesByProfile: {
      Default: [
        { hostKey: '.theh2academy.com', name: 'wordpress_logged_in_ee', value: SECRET },
        { hostKey: '.theh2academy.com', name: 'other', value: 'plain-ish', prefix: 'plain' },
      ],
    },
  });
  const browsers: BrowserCandidate[] = [{ id: 'xvast', name: 'Xvast', userDataDir }];
  return fn(browsers, (pk) => Promise.resolve(pk)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test('runDiagnose reports cookie details without ever printing a value', async () => {
  await withFakeBrowser(async (browsers, unprotect) => {
    const lines: string[] = [];
    const code = await runDiagnose(['theh2academy.com'], {
      out: (l) => lines.push(l),
      browsers,
      unprotect,
      nowSeconds: 1_000,
    });
    const text = lines.join('\n');
    assert.equal(code, 0);
    assert.equal(text.includes(SECRET), false, 'cookie value must never appear');
    assert.match(text, /wordpress_logged_in_ee/);
    assert.match(text, /value length/);
    assert.match(text, /schema version: 24/);
    assert.match(text, /v10=/);
  });
});

test('runDiagnose --json emits valid JSON with no cookie value', async () => {
  await withFakeBrowser(async (browsers, unprotect) => {
    const lines: string[] = [];
    const code = await runDiagnose(['theh2academy.com', '--json'], {
      out: (l) => lines.push(l),
      browsers,
      unprotect,
      nowSeconds: 1_000,
    });
    assert.equal(code, 0);
    const text = lines.join('\n');
    assert.equal(text.includes(SECRET), false);
    const parsed: unknown = JSON.parse(text);
    assert.ok(parsed !== null && typeof parsed === 'object' && 'browsers' in parsed);
  });
});

test('runDiagnose does not crash on a non-existent browser directory', async () => {
  const lines: string[] = [];
  const browsers: BrowserCandidate[] = [{ id: 'chrome', name: 'Chrome', userDataDir: '/no/such/dir' }];
  const code = await runDiagnose([], { out: (l) => lines.push(l), browsers, unprotect: (pk) => Promise.resolve(pk) });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /Chrome/);
});

test('runDiagnose includes a CDP section when --cdp is given', async () => {
  const lines: string[] = [];
  const fetchImpl: typeof fetch = () =>
    Promise.resolve(
      new Response(JSON.stringify({ Browser: 'Chrome/120', 'Protocol-Version': '1.3' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  const code = await runDiagnose(['theh2academy.com', '--cdp', 'http://127.0.0.1:9222'], {
    out: (l) => lines.push(l),
    browsers: [],
    fetchImpl,
  });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /CDP \/json\/version/);
  assert.match(lines.join('\n'), /Chrome\/120/);
});

test('runDiagnose reports a per-profile error and still returns 0 when the cookie DB cannot be copied', async () => {
  await withFakeBrowser(async (browsers, unprotect) => {
    const lines: string[] = [];
    const code = await runDiagnose(['theh2academy.com'], {
      out: (l) => lines.push(l),
      browsers,
      unprotect,
      // A temp dir that does not exist makes copyCookieDb's mkdtemp throw ENOENT.
      tmpDir: join(tmpdir(), 'diag-missing-' + randomBytes(4).toString('hex')),
    });
    const text = lines.join('\n');
    assert.equal(code, 0);
    assert.match(text, /\[Default\]/);
    assert.match(text, /خطأ \(error\): .*ENOENT/);
    assert.equal(text.includes(SECRET), false);
  });
});

test('runDiagnose --json still resolves when the cookie DB cannot be copied', async () => {
  await withFakeBrowser(async (browsers, unprotect) => {
    const lines: string[] = [];
    const code = await runDiagnose(['theh2academy.com', '--json'], {
      out: (l) => lines.push(l),
      browsers,
      unprotect,
      tmpDir: join(tmpdir(), 'diag-missing-' + randomBytes(4).toString('hex')),
    });
    assert.equal(code, 0);
    const parsed = JSON.parse(lines.join('\n')) as { browsers: { profiles: { error?: string }[] }[] };
    assert.match(parsed.browsers[0]?.profiles[0]?.error ?? '', /ENOENT/);
  });
});

test('the diagnose CLI entry exits 0 and prints the error when the temp dir is unusable', () => {
  if (process.platform === 'win32') return; // TMPDIR is only honoured by os.tmpdir() off Windows
  const dir = mkdtempSync(join(tmpdir(), 'diag-cli-'));
  try {
    const localAppData = join(dir, 'LocalAppData');
    createFakeUserDataDir({
      userDataDir: join(localAppData, 'Xvast', 'User Data'),
      key: randomBytes(32),
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'wordpress_logged_in_ee', value: SECRET }] },
    });
    const entry = fileURLToPath(new URL('./diagnose.js', import.meta.url));
    const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', entry, 'theh2academy.com'], {
      encoding: 'utf8',
      env: { ...process.env, LOCALAPPDATA: localAppData, TMPDIR: join(dir, 'missing-tmp') },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /\[Xvast\]/);
    assert.match(run.stdout, /خطأ \(error\): .*ENOENT/);
    assert.equal((run.stdout + run.stderr).includes(SECRET), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
