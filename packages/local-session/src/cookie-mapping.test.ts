import test from 'node:test';
import assert from 'node:assert/strict';
import type { RawCookieRow } from './cookie-db.js';
import type { SessionCookie } from './cookie-mapping.js';
import {
  CHROME_EPOCH_OFFSET_SECONDS,
  chromeTimeToUnixSeconds,
  cookieDomainSuffix,
  cookieMatchesUrl,
  mapSameSite,
  toCookieHeader,
  toSessionCookie,
} from './cookie-mapping.js';
import { Buffer } from 'node:buffer';

function row(overrides: Partial<RawCookieRow>): RawCookieRow {
  return {
    hostKey: '.theh2academy.com',
    name: 'c',
    encryptedValue: Buffer.alloc(0),
    value: '',
    path: '/',
    expiresUtc: 0n,
    isSecure: false,
    isHttpOnly: false,
    sameSite: 1,
    ...overrides,
  };
}

function cookie(overrides: Partial<SessionCookie>): SessionCookie {
  return {
    name: 'c',
    value: 'v',
    domain: '.theh2academy.com',
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    ...overrides,
  };
}

test('chromeTimeToUnixSeconds converts a known value and maps 0 to -1', () => {
  assert.equal(chromeTimeToUnixSeconds(0n), -1);
  // 2024-01-01T00:00:00Z == 1704067200 unix.
  const chromeTime = BigInt(1704067200 + CHROME_EPOCH_OFFSET_SECONDS) * 1_000_000n;
  assert.equal(chromeTimeToUnixSeconds(chromeTime), 1704067200);
});

test('mapSameSite maps the Chromium integers', () => {
  assert.equal(mapSameSite(-1), undefined);
  assert.equal(mapSameSite(0), 'None');
  assert.equal(mapSameSite(1), 'Lax');
  assert.equal(mapSameSite(2), 'Strict');
});

test('toSessionCookie drops expired cookies', () => {
  const past = BigInt(1_000 + CHROME_EPOCH_OFFSET_SECONDS) * 1_000_000n; // unix 1000
  assert.equal(toSessionCookie(row({ expiresUtc: past }), 'v', 2_000), null);
});

test('toSessionCookie keeps session cookies and forces secure for SameSite=None', () => {
  const c = toSessionCookie(row({ expiresUtc: 0n, sameSite: 0, isSecure: false }), 'v', 2_000);
  assert.ok(c);
  assert.equal(c?.expires, -1);
  assert.equal(c?.sameSite, 'None');
  assert.equal(c?.secure, true);
});

test('toSessionCookie defaults an empty path to /', () => {
  const c = toSessionCookie(row({ path: '' }), 'v', 2_000);
  assert.equal(c?.path, '/');
});

test('cookieDomainSuffix handles 2-, 3-label and compound TLDs', () => {
  assert.equal(cookieDomainSuffix('https://students.theh2academy.com/x'), 'theh2academy.com');
  assert.equal(cookieDomainSuffix('learn.blanoia.com'), 'blanoia.com');
  assert.equal(cookieDomainSuffix('a.b.co.uk'), 'b.co.uk');
  assert.equal(cookieDomainSuffix('theh2academy.com'), 'theh2academy.com');
  assert.equal(cookieDomainSuffix('https://deep.sub.example.ac.uk/p'), 'example.ac.uk');
});

test('cookieMatchesUrl respects leading-dot domain, exact domain, secure, and path', () => {
  const dotCookie = cookie({ domain: '.theh2academy.com', path: '/' });
  assert.equal(cookieMatchesUrl(dotCookie, 'https://students.theh2academy.com/courses'), true);
  assert.equal(cookieMatchesUrl(dotCookie, 'https://theh2academy.com/'), true);
  assert.equal(cookieMatchesUrl(dotCookie, 'https://evil-theh2academy.com/'), false);

  const hostCookie = cookie({ domain: 'students.theh2academy.com' });
  assert.equal(cookieMatchesUrl(hostCookie, 'https://students.theh2academy.com/'), true);
  assert.equal(cookieMatchesUrl(hostCookie, 'https://other.theh2academy.com/'), false);

  const secureCookie = cookie({ secure: true });
  assert.equal(cookieMatchesUrl(secureCookie, 'http://students.theh2academy.com/'), false);
  assert.equal(cookieMatchesUrl(secureCookie, 'https://students.theh2academy.com/'), true);

  const pathCookie = cookie({ path: '/courses' });
  assert.equal(cookieMatchesUrl(pathCookie, 'https://students.theh2academy.com/courses/x'), true);
  assert.equal(cookieMatchesUrl(pathCookie, 'https://students.theh2academy.com/other'), false);
});

test('toCookieHeader lists matching cookies longest-path-first and skips non-matching', () => {
  const cookies: SessionCookie[] = [
    cookie({ name: 'root', value: '1', path: '/' }),
    cookie({ name: 'deep', value: '2', path: '/courses' }),
    cookie({ name: 'secureonly', value: '3', path: '/', secure: true }),
    cookie({ name: 'elsewhere', value: '4', domain: '.other.com' }),
  ];
  assert.equal(toCookieHeader(cookies, 'http://students.theh2academy.com/courses/x'), 'deep=2; root=1');
  assert.equal(toCookieHeader([], 'http://students.theh2academy.com/'), '');
});
