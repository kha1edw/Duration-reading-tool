// Bunny Stream duration: resolve the per-library pull zone from the embed page, then
// sum the HLS playlist. Port of the Bunny half of the old tool's `bunny_seconds`, with
// a shared (non-global) host cache and a Referer fallback.

import type { HttpOptions } from "./http.js";
import { fetchText, HttpError } from "./http.js";
import { hlsDurationSeconds } from "./hls.js";

/** A reference to a Bunny Stream video. */
export interface BunnyRef {
  libraryId: string;
  videoId: string;
  token?: string;
  expires?: string;
  embedUrl?: string;
}

/** Hosts that embed Bunny Stream players. */
export const BUNNY_EMBED_HOSTS = [
  "iframe.mediadelivery.net",
  "player.mediadelivery.net",
  "video.bunnycdn.com",
] as const;

/** Referer sent with Bunny embed and playlist requests. */
export const BUNNY_REFERER = "https://iframe.mediadelivery.net/";

/** Matches a Bunny pull-zone host inside embed HTML. */
export const PULL_ZONE_RE = /https?:\/\/([a-z0-9-]+\.b-cdn\.net)/i;

const EMBED_PATH_RE = /^\/(?:embed|play)\/(\d+)\/([0-9a-f-]{32,40})\/?$/i;
const EMBED_HOSTS_ALT = BUNNY_EMBED_HOSTS.map((h) => h.replace(/\./g, "\\.")).join("|");
// Scheme and `//` are optional (the old BUNNY_RE matched the bare host+path, and WP
// editors / CDN rewriters emit protocol-relative src attributes). The lookbehind keeps
// a longer hostname such as `x-iframe.mediadelivery.net` from matching.
const EMBED_URL_RE = new RegExp(
  `(?<![a-z0-9.-])(?:https?:)?(?://)?(?:${EMBED_HOSTS_ALT})/(?:embed|play)/(\\d+)/([0-9a-f-]{32,40})([^"'\\s<>]*)`,
  "i",
);

/** Decode the ampersand entity forms seen in attribute URLs: &amp; and WordPress's &#038; / &#38; / &#x26;. */
function decodeAmpersands(s: string): string {
  return s.replace(/&(?:amp|#0*38|#x0*26);/gi, "&");
}

/** Normalise a matched embed URL to an absolute `https://host/...` form (keeping an explicit http:). */
function absoluteEmbedUrl(matched: string): string {
  const scheme = /^(https?:)/i.exec(matched)?.[1]?.toLowerCase() ?? "https:";
  const rest = matched.replace(/^https?:/i, "").replace(/^\/\//, "");
  return `${scheme}//${rest}`;
}

/** Parse a Bunny embed/play URL (absolute or protocol-relative) into a reference, or null if it is not one. */
export function parseBunnyEmbedUrl(url: string): BunnyRef | null {
  let u: URL;
  try {
    u = new URL(url.startsWith("//") ? `https:${url}` : url);
  } catch {
    return null;
  }
  if (!(BUNNY_EMBED_HOSTS as readonly string[]).includes(u.hostname.toLowerCase())) return null;
  const m = EMBED_PATH_RE.exec(u.pathname);
  if (!m || m[1] === undefined || m[2] === undefined) return null;
  const ref: BunnyRef = { libraryId: m[1], videoId: m[2], embedUrl: url };
  const token = u.searchParams.get("token");
  const expires = u.searchParams.get("expires");
  if (token) ref.token = token;
  if (expires) ref.expires = expires;
  return ref;
}

/**
 * Find the first Bunny embed URL anywhere in HTML (iframe/src/anchor/data attribute),
 * absolute, protocol-relative or bare host, decoding &amp; / &#038; in the query.
 */
export function findBunnyEmbed(html: string): BunnyRef | null {
  const m = EMBED_URL_RE.exec(html);
  if (!m || m[1] === undefined || m[2] === undefined) return null;
  const rest = decodeAmpersands(m[3] ?? "");
  const ref: BunnyRef = { libraryId: m[1], videoId: m[2], embedUrl: absoluteEmbedUrl(decodeAmpersands(m[0])) };
  const q = rest.indexOf("?");
  if (q >= 0) {
    const params = new URLSearchParams(rest.slice(q + 1));
    const token = params.get("token");
    const expires = params.get("expires");
    if (token) ref.token = token;
    if (expires) ref.expires = expires;
  }
  return ref;
}

/** Parse an ISO-8601 duration (PT1H27M4S → 5224), allowing fractional seconds. */
export function parseIsoDuration(iso: string): number | null {
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(
    iso.trim(),
  );
  if (!m) return null;
  const [, d, h, min, s] = m;
  if (d === undefined && h === undefined && min === undefined && s === undefined) return null;
  return (
    (d ? Number(d) : 0) * 86400 + (h ? Number(h) : 0) * 3600 + (min ? Number(min) : 0) * 60 + (s ? Number(s) : 0)
  );
}

/** Scan application/ld+json blocks for a VideoObject "duration":"PT..." (cheap cross-check). */
export function findJsonLdDuration(html: string): number | null {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const body = m[1];
    if (body === undefined) continue;
    const dm = /"duration"\s*:\s*"(P[^"]+)"/i.exec(body);
    if (dm?.[1] !== undefined) {
      const seconds = parseIsoDuration(dm[1]);
      if (seconds !== null) return seconds;
    }
  }
  return null;
}

/** Options for a networked Bunny probe. */
export interface BunnyProbeOptions extends HttpOptions {
  /** Skip the embed fetch when the pull-zone host is already known. */
  pullZoneHost?: string;
  /** Shared libraryId → pull-zone host cache (per job; not a module global). */
  hostCache?: Map<string, string>;
  /** Fallback Referer used when the default Referer gets a 403 on the embed. */
  lessonUrl?: string;
}

/** Result of a networked Bunny probe. */
export interface BunnyProbeResult {
  seconds: number;
  pullZoneHost: string;
  masterUrl: string;
  mediaUrl: string;
  segments: number;
  jsonLdSeconds?: number | null;
}

function buildEmbedUrl(ref: BunnyRef): string {
  const u = new URL(`https://iframe.mediadelivery.net/embed/${ref.libraryId}/${ref.videoId}`);
  if (ref.token) u.searchParams.set("token", ref.token);
  if (ref.expires) u.searchParams.set("expires", ref.expires);
  return u.toString();
}

function buildPlaylistUrl(host: string, ref: BunnyRef): string {
  const u = new URL(`https://${host}/${ref.videoId}/playlist.m3u8`);
  if (ref.token) u.searchParams.set("token", ref.token);
  if (ref.expires) u.searchParams.set("expires", ref.expires);
  return u.toString();
}

/**
 * Read a Bunny Stream video's duration. Resolves the pull-zone host (from option, cache,
 * or the embed page), then sums the HLS playlist. A 403 on the embed retries once with
 * the lesson URL as Referer; a 404 on a cached host re-resolves once.
 */
export async function bunnyDurationSeconds(ref: BunnyRef, opts: BunnyProbeOptions = {}): Promise<BunnyProbeResult> {
  const hostCache = opts.hostCache;
  let jsonLdSeconds: number | null | undefined;

  const resolveHost = async (): Promise<{ host: string; source: "option" | "cache" | "embed" }> => {
    if (opts.pullZoneHost) return { host: opts.pullZoneHost, source: "option" };
    const cached = hostCache?.get(ref.libraryId);
    if (cached) return { host: cached, source: "cache" };
    const embedUrl = buildEmbedUrl(ref);
    let html: string;
    try {
      html = await fetchText(embedUrl, { ...opts, referer: BUNNY_REFERER });
    } catch (e) {
      if (e instanceof HttpError && e.status === 403 && opts.lessonUrl) {
        html = await fetchText(embedUrl, { ...opts, referer: opts.lessonUrl });
      } else {
        throw e;
      }
    }
    jsonLdSeconds = findJsonLdDuration(html);
    const host = PULL_ZONE_RE.exec(html)?.[1];
    if (!host) throw new Error("Bunny CDN host not found");
    hostCache?.set(ref.libraryId, host);
    return { host, source: "embed" };
  };

  let retried = false;
  const run = async (): Promise<BunnyProbeResult> => {
    const { host, source } = await resolveHost();
    const masterUrl = buildPlaylistUrl(host, ref);
    try {
      const hls = await hlsDurationSeconds(masterUrl, { ...opts, referer: BUNNY_REFERER });
      const result: BunnyProbeResult = {
        seconds: hls.seconds,
        pullZoneHost: host,
        masterUrl,
        mediaUrl: hls.mediaUrl,
        segments: hls.segments,
      };
      if (jsonLdSeconds !== undefined) result.jsonLdSeconds = jsonLdSeconds;
      return result;
    } catch (e) {
      if (!retried && e instanceof HttpError && e.status === 404 && source === "cache" && hostCache) {
        retried = true;
        hostCache.delete(ref.libraryId);
        jsonLdSeconds = undefined;
        return run();
      }
      throw e;
    }
  };

  return run();
}
