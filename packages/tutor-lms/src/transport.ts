// CLI transport helpers: cookie-header hygiene, secret redaction, same-site
// checks and a byte-capped fetch for HTML pages. Cookie VALUES never leave this
// module except inside the Cookie request header itself.

import { isIP } from "node:net";

/** Upper bound on an HTML page body fetched by the CLI (course / lesson pages). */
export const MAX_HTML_BYTES = 8 * 1024 * 1024;

// A cookie value shorter than this is never treated as a secret (it would only
// mangle unrelated text such as "true" or "1" in reports).
const MIN_SECRET_LENGTH = 8;
// Purely alphabetic values are only redacted from this length on.
const MIN_ALPHA_SECRET_LENGTH = 16;
const LOGIN_COOKIE_PREFIXES = ["wordpress_logged_in", "wordpress_sec"];

/** Result of sanitizing a raw Cookie header string. */
export interface SanitizedCookieHeader {
  /** A single-line header value (pairs joined with '; '); '' when nothing is left. */
  header: string;
  /** Number of non-empty lines the input had (a DevTools copy gives one cookie per line). */
  lines: number;
  /** Number of control characters (NUL etc.) that were removed. */
  removedControlChars: number;
}

/**
 * Collapse a raw Cookie header — possibly multi-line or containing control
 * characters — into one valid header value. undici rejects CR / LF / NUL inside a
 * header value with a TypeError that echoes the WHOLE value, so this must run
 * before the header is ever handed to fetch.
 */
export function sanitizeCookieHeader(raw: string): SanitizedCookieHeader {
  const lines = raw
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const pairs: string[] = [];
  for (const line of lines) {
    for (const part of line.split(";")) {
      const pair = part.trim();
      if (pair) pairs.push(pair);
    }
  }
  let removedControlChars = 0;
  const header = pairs.join("; ").replace(/[\u0000-\u001f\u007f]/g, () => {
    removedControlChars += 1;
    return "";
  });
  return { header, lines: lines.length, removedControlChars };
}

/** Whether a cookie value is worth redacting (long enough and token-like). */
function looksSecret(value: string): boolean {
  if (value.length < MIN_SECRET_LENGTH) return false;
  if (/[0-9%_\-.~+/=|]/.test(value)) return true;
  return value.length >= MIN_ALPHA_SECRET_LENGTH;
}

function isLoginCookieName(name: string): boolean {
  return LOGIN_COOKIE_PREFIXES.some((p) => name.startsWith(p));
}

/**
 * The secret-looking parts of a raw Cookie header: the whole header, every
 * `name=value` pair and every token-like value. Feed the result to makeRedactor.
 */
export function cookieHeaderSecrets(header: string): string[] {
  const out = new Set<string>();
  const whole = header.trim();
  if (whole.length >= MIN_SECRET_LENGTH) out.add(whole);
  for (const part of whole.split(/[;\r\n]+/)) {
    const pair = part.trim();
    if (!pair) continue;
    if (pair.length >= MIN_SECRET_LENGTH) out.add(pair);
    const eq = pair.indexOf("=");
    const name = eq >= 0 ? pair.slice(0, eq).trim() : "";
    const value = eq >= 0 ? pair.slice(eq + 1).trim() : pair;
    if (looksSecret(value) || (isLoginCookieName(name) && value.length >= 4)) out.add(value);
  }
  return [...out];
}

/** The secret-looking parts of borrowed browser cookies (values and `name=value` pairs). */
export function sessionCookieSecrets(cookies: ReadonlyArray<{ name: string; value: string }>): string[] {
  const out = new Set<string>();
  for (const c of cookies) {
    const pair = `${c.name}=${c.value}`;
    if (pair.length >= MIN_SECRET_LENGTH) out.add(pair);
    if (looksSecret(c.value) || (isLoginCookieName(c.name) && c.value.length >= 4)) out.add(c.value);
  }
  return [...out];
}

/**
 * Build a function that replaces every listed secret in a text with '[redacted]'
 * (longest first). The list is read on each call, so it may grow after creation.
 */
export function makeRedactor(secrets: readonly string[]): (text: string) => string {
  return (text: string): string => {
    const list = [...new Set(secrets.filter((s) => s.length > 0))].sort((a, b) => b.length - a.length);
    let out = text;
    for (const s of list) {
      if (out.includes(s)) out = out.split(s).join("[redacted]");
    }
    return out;
  };
}

/**
 * True when `url` belongs to the course's site: the course host itself, or (for
 * DNS names only) a host under the course's registrable suffix. An IP-literal
 * course host must match exactly — a dotted suffix means nothing for addresses.
 */
export function isSameSiteUrl(url: string, courseHost: string, suffix: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  const course = courseHost.toLowerCase();
  if (host === course) return true;
  if (isIP(course) !== 0 || isIP(host) !== 0) return false;
  const sfx = suffix.toLowerCase();
  return sfx !== "" && (host === sfx || host.endsWith(`.${sfx}`));
}

// Statuses whose Response may not carry a body (new Response() would throw).
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * Wrap a fetch so that a response body larger than `maxBytes` fails while it is
 * still streaming (bounded memory) instead of being buffered whole. A declared
 * Content-Length over the cap fails before any body byte is read. Only used for
 * HTML pages; the video probes bound their own reads.
 */
export function cappedFetch(base: typeof fetch, maxBytes: number): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const res = await base(input, init);
    if (!res.body || NULL_BODY_STATUSES.has(res.status)) return res;
    const declared = res.headers.get("content-length");
    if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
      try {
        await res.body.cancel();
      } catch {
        // ignore
      }
      throw new Error(`response body exceeds ${maxBytes} bytes (Content-Length ${declared.trim()})`);
    }
    let received = 0;
    const limiter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller): void {
        received += chunk.byteLength;
        if (received > maxBytes) {
          controller.error(new Error(`response body exceeds ${maxBytes} bytes`));
          return;
        }
        controller.enqueue(chunk);
      },
    });
    return new Response(res.body.pipeThrough(limiter), {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }) as typeof fetch;
}
