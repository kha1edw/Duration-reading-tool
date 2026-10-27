import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Buffer } from 'node:buffer';
import type { BrowserCandidate } from './chromium-paths.js';
import { borrowSession } from './borrow.js';
import { createFakeUserDataDir } from './test-utils/cookie-db-builder.js';

const URL = 'https://students.theh2academy.com/courses/x';

// Identity unprotect: the fake Local State stores the real key as its protected key.
const identityUnprotect = (pk: Buffer): Promise<Buffer> => Promise.resolve(pk);

function withTmp(fn: (dir: string, key: Buffer) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'borrow-test-'));
  const key = randomBytes(32);
  return fn(dir, key).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function candidate(id: BrowserCandidate['id'], name: string, userDataDir: string): BrowserCandidate {
  return { id, name, userDataDir };
}

test('borrowSession keeps the unconfirmed first browser but prefers a later logged-in one', async () => {
  await withTmp(async (dir, key) => {
    const b1 = join(dir, 'b1');
    const b2 = join(dir, 'b2');
    createFakeUserDataDir({
      userDataDir: b1,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'plain_session', value: 'v' }] },
    });
    createFakeUserDataDir({
      userDataDir: b2,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'wordpress_logged_in_zz', value: 'v' }] },
    });
    const result = await borrowSession({
      url: URL,
      browsers: [candidate('chrome', 'Chrome', b1), candidate('xvast', 'Xvast', b2)],
      unprotect: identityUnprotect,
    });
    assert.equal(result.ok, true);
    assert.equal(result.browser, 'xvast');
    assert.equal(result.loggedIn, true);
    assert.deepEqual(result.loggedInCookieNames, ['wordpress_logged_in_zz']);
    assert.deepEqual(
      result.attempts.map((a) => `${a.browser}/${a.outcome}`),
      ['chrome/cookies-unconfirmed', 'xvast/logged-in'],
    );
  });
});

test('borrowSession returns the first logged-in browser without evaluating later ones', async () => {
  await withTmp(async (dir, key) => {
    const b1 = join(dir, 'b1');
    const b2 = join(dir, 'b2');
    createFakeUserDataDir({
      userDataDir: b1,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'wordpress_logged_in_aa', value: 'v' }] },
    });
    createFakeUserDataDir({
      userDataDir: b2,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'wordpress_logged_in_bb', value: 'v' }] },
    });
    const result = await borrowSession({
      url: URL,
      browsers: [candidate('xvast', 'Xvast', b1), candidate('chrome', 'Chrome', b2)],
      unprotect: identityUnprotect,
    });
    assert.equal(result.browser, 'xvast');
    assert.equal(result.attempts.length, 1);
  });
});

test('borrowSession records app-bound and continues to the next browser', async () => {
  await withTmp(async (dir, key) => {
    const b1 = join(dir, 'b1');
    const b2 = join(dir, 'b2');
    createFakeUserDataDir({
      userDataDir: b1,
      appBound: true,
      omitDpapiKey: true,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'x', value: 'v', prefix: 'plain' }] },
    });
    createFakeUserDataDir({
      userDataDir: b2,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'wordpress_logged_in_cc', value: 'v' }] },
    });
    const result = await borrowSession({
      url: URL,
      browsers: [candidate('chrome', 'Chrome', b1), candidate('xvast', 'Xvast', b2)],
      unprotect: identityUnprotect,
    });
    assert.equal(result.browser, 'xvast');
    assert.equal(result.attempts[0]?.outcome, 'app-bound');
    assert.equal(result.attempts[1]?.outcome, 'logged-in');
  });
});

test('borrowSession reports no-db when a profile has no cookie store', async () => {
  await withTmp(async (dir, key) => {
    const b1 = join(dir, 'b1');
    createFakeUserDataDir({ userDataDir: b1, key }); // no cookiesByProfile -> no Cookies file
    const result = await borrowSession({
      url: URL,
      browsers: [candidate('chrome', 'Chrome', b1)],
      unprotect: identityUnprotect,
    });
    assert.equal(result.ok, false);
    assert.equal(result.attempts[0]?.outcome, 'no-db');
    assert.deepEqual(result.cookies, []);
  });
});

test('borrowSession falls back to unconfirmed cookies when nothing is logged in', async () => {
  await withTmp(async (dir, key) => {
    const b1 = join(dir, 'b1');
    createFakeUserDataDir({
      userDataDir: b1,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'anon', value: 'v' }] },
    });
    const result = await borrowSession({
      url: URL,
      browsers: [candidate('chrome', 'Chrome', b1)],
      unprotect: identityUnprotect,
    });
    assert.equal(result.ok, true);
    assert.equal(result.loggedIn, false);
    assert.equal(result.browser, 'chrome');
    assert.equal(result.cookies.length, 1);
  });
});

test('borrowSession reports unsupported=platform off Windows with no injected browsers', async () => {
  if (process.platform === 'win32') return;
  const result = await borrowSession({ url: URL, env: {} as NodeJS.ProcessEnv });
  assert.equal(result.ok, false);
  assert.equal(result.unsupported, 'platform');
});

test('borrowSession never exposes cookie values in attempts', async () => {
  await withTmp(async (dir, key) => {
    const b1 = join(dir, 'b1');
    const secret = 'TOP-SECRET-COOKIE-VALUE';
    createFakeUserDataDir({
      userDataDir: b1,
      key,
      cookiesByProfile: { Default: [{ hostKey: '.theh2academy.com', name: 'wordpress_logged_in_dd', value: secret }] },
    });
    const result = await borrowSession({
      url: URL,
      browsers: [candidate('xvast', 'Xvast', b1)],
      unprotect: identityUnprotect,
    });
    assert.equal(JSON.stringify(result.attempts).includes(secret), false);
    // The value is present in the returned cookies (that is their purpose) but not in logs/attempts.
    assert.equal(result.cookies[0]?.value, secret);
  });
});
