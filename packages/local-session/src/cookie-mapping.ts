// Map raw Chromium cookie rows to Playwright's addCookies shape, and build Cookie headers.
// New in the TS port: the old tool only ever emitted a flat "name=value; ..." string.
import type { RawCookieRow } from './cookie-db.js';

/** A cookie in Playwright's addCookies() shape (also what toCookieHeader consumes). */
export interface SessionCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Unix seconds, or -1 for a session cookie. */
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

/** Seconds between the Windows FILETIME epoch (1601) and the Unix epoch (1970). */
export const CHROME_EPOCH_OFFSET_SECONDS = 11644473600;

/** Convert a Chromium expires_utc (microseconds since 1601) to Unix seconds; 0 -> -1 (session). */
export function chromeTimeToUnixSeconds(expiresUtc: bigint): number {
  if (expiresUtc === 0n) return -1;
  return Number(expiresUtc / 1_000_000n) - CHROME_EPOCH_OFFSET_SECONDS;
}

/** Map Chromium's samesite integer to Playwright's sameSite string (-1 -> undefined). */
export function mapSameSite(v: number): SessionCookie['sameSite'] {
  switch (v) {
    case 0:
      return 'None';
    case 1:
      return 'Lax';
    case 2:
      return 'Strict';
    default:
      return undefined;
  }
}

/**
 * Convert a raw cookie row plus its decrypted value into a SessionCookie.
 * Returns null when the cookie is already expired. Forces secure for SameSite=None,
 * and defaults an empty path to '/'.
 */
export function toSessionCookie(
  row: RawCookieRow,
  value: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): SessionCookie | null {
  const expires = chromeTimeToUnixSeconds(row.expiresUtc);
  if (expires !== -1 && expires <= nowSeconds) return null;

  const sameSite = mapSameSite(row.sameSite);
  const cookie: SessionCookie = {
    name: row.name,
    value,
    domain: row.hostKey,
    path: row.path.length > 0 ? row.path : '/',
    expires,
    httpOnly: row.isHttpOnly,
    secure: sameSite === 'None' ? true : row.isSecure,
  };
  if (sameSite !== undefined) cookie.sameSite = sameSite;
  return cookie;
}

const SECOND_LEVEL_LABELS = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']);

/**
 * Compute the registrable cookie-domain suffix of a URL or bare host.
 * e.g. students.theh2academy.com -> theh2academy.com; a.b.co.uk -> b.co.uk.
 */
export function cookieDomainSuffix(url: string): string {
  const host = hostnameOf(url);
  const labels = host.split('.').filter((l) => l.length > 0);
  if (labels.length <= 2) return labels.join('.');
  const secondLast = labels[labels.length - 2];
  if (secondLast !== undefined && SECOND_LEVEL_LABELS.has(secondLast)) {
    return labels.slice(-3).join('.');
  }
  return labels.slice(-2).join('.');
}

/**
 * True when a cookie should be sent to a URL: domain match (leading-dot or exact),
 * RFC 6265 path-match, and secure-only-over-https.
 */
export function cookieMatchesUrl(c: SessionCookie, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const domain = c.domain.toLowerCase();

  let domainOk: boolean;
  if (domain.startsWith('.')) {
    domainOk = host === domain.slice(1) || host.endsWith(domain);
  } else {
    domainOk = host === domain;
  }
  if (!domainOk) return false;

  if (c.secure && parsed.protocol !== 'https:') return false;

  return pathMatches(parsed.pathname, c.path);
}

/**
 * Build a Cookie header value for the cookies that match a URL, longest path first.
 * Returns '' when none match. Values are emitted verbatim (never logged elsewhere).
 */
export function toCookieHeader(cookies: SessionCookie[], url: string): string {
  const matching = cookies.filter((c) => cookieMatchesUrl(c, url));
  matching.sort((a, b) => b.path.length - a.path.length);
  return matching.map((c) => `${c.name}=${c.value}`).join('; ');
}

// RFC 6265 §5.1.4 path-match.
function pathMatches(requestPath: string, cookiePath: string): boolean {
  const rp = requestPath.length > 0 ? requestPath : '/';
  const cp = cookiePath.length > 0 ? cookiePath : '/';
  if (rp === cp) return true;
  if (rp.startsWith(cp)) {
    if (cp.endsWith('/')) return true;
    if (rp.charAt(cp.length) === '/') return true;
  }
  return false;
}

// Extract a lowercased hostname from a URL, or from a bare host[:port][/path] string.
function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    const noScheme = url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    const hostPart = noScheme.split('/')[0] ?? noScheme;
    const host = hostPart.split(':')[0] ?? hostPart;
    return host.toLowerCase().replace(/^\.+/, '');
  }
}
