// HLS (.m3u8) duration by summing #EXTINF segment durations. Generic port of the
// m3u8 half of the old tool's `bunny_seconds`, with query-preserving URL resolution.

import type { HttpOptions } from "./http.js";
import { fetchText } from "./http.js";

/** A variant stream referenced from a master playlist. */
export interface M3u8Variant {
  uri: string;
  bandwidth?: number;
  resolution?: string;
}

/** A parsed m3u8 manifest. */
export interface ParsedM3u8 {
  kind: "master" | "media" | "unknown";
  variants: M3u8Variant[];
  segmentDurations: number[];
  totalSeconds: number;
  endList: boolean;
}

// A duration is a decimal number; a lone '.' (Number('.') === NaN) must not match,
// otherwise one malformed tag would poison the whole sum.
const EXTINF_RE = /^#EXTINF:\s*(\d+(?:\.\d*)?|\.\d+)/;

/** The #EXTINF duration on a trimmed line, or null when absent / not a finite number. */
function extinfSeconds(line: string): number | null {
  const m = EXTINF_RE.exec(line);
  if (m?.[1] === undefined) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** Sum every #EXTINF duration in a media playlist (malformed tags are skipped). */
export function sumExtinf(text: string): number {
  let sum = 0;
  for (const raw of text.split(/\r?\n/)) {
    const n = extinfSeconds(raw.trim());
    if (n !== null) sum += n;
  }
  return sum;
}

/**
 * Parse an m3u8 into master / media / unknown. A playlist is a master when it has any
 * #EXT-X-STREAM-INF (each variant's URI is the next non-empty, non-comment line), and a
 * media playlist when it has any #EXTINF or #EXT-X-TARGETDURATION.
 */
export function parseM3u8(text: string): ParsedM3u8 {
  const lines = text.split(/\r?\n/);
  const variants: M3u8Variant[] = [];
  const segmentDurations: number[] = [];
  let endList = false;
  let hasStream = false;
  let hasMedia = false;

  for (let i = 0; i < lines.length; i++) {
    const t = (lines[i] ?? "").trim();
    if (t === "") continue;
    if (t.startsWith("#EXT-X-STREAM-INF")) {
      hasStream = true;
      const attrs = t.slice(t.indexOf(":") + 1);
      const bandwidth = /(?:^|,)\s*BANDWIDTH=(\d+)/i.exec(attrs)?.[1];
      const resolution = /(?:^|,)\s*RESOLUTION=(\d+x\d+)/i.exec(attrs)?.[1];
      let uri: string | undefined;
      for (let j = i + 1; j < lines.length; j++) {
        const next = (lines[j] ?? "").trim();
        if (next === "" || next.startsWith("#")) continue;
        uri = next;
        break;
      }
      if (uri !== undefined) {
        const variant: M3u8Variant = { uri };
        if (bandwidth !== undefined) variant.bandwidth = Number(bandwidth);
        if (resolution !== undefined) variant.resolution = resolution;
        variants.push(variant);
      }
      continue;
    }
    if (t.startsWith("#EXTINF")) {
      hasMedia = true;
      const n = extinfSeconds(t);
      if (n !== null) segmentDurations.push(n);
      continue;
    }
    if (t.startsWith("#EXT-X-TARGETDURATION")) {
      hasMedia = true;
      continue;
    }
    if (t.startsWith("#EXT-X-ENDLIST")) endList = true;
  }

  const totalSeconds = segmentDurations.reduce((a, b) => a + b, 0);
  const kind: ParsedM3u8["kind"] = hasStream ? "master" : hasMedia ? "media" : "unknown";
  return { kind, variants, segmentDurations, totalSeconds, endList };
}

/** Resolve a manifest URI against its base, keeping any query string (the old tool dropped it). */
export function resolveManifestUrl(uri: string, baseUrl: string): string {
  return new URL(uri, baseUrl).toString();
}

/** Options for a networked HLS probe. */
export interface HlsProbeOptions extends HttpOptions {
  /** Choose a variant from a master playlist; default is the first (old behaviour). */
  pickVariant?: (variants: M3u8Variant[]) => M3u8Variant;
}

/** Result of a networked HLS probe. */
export interface HlsProbeResult {
  seconds: number;
  mediaUrl: string;
  segments: number;
  masterUrl?: string;
}

/**
 * Read an HLS duration. A master playlist takes one hop to the chosen variant, then the
 * segments are summed. A variant that is itself a master, or an empty media playlist,
 * throws.
 */
export async function hlsDurationSeconds(manifestUrl: string, opts: HlsProbeOptions = {}): Promise<HlsProbeResult> {
  const text = await fetchText(manifestUrl, opts);
  const parsed = parseM3u8(text);

  if (parsed.kind === "media") {
    if (parsed.segmentDurations.length === 0) throw new Error("empty HLS media playlist (0 segments)");
    if (!Number.isFinite(parsed.totalSeconds)) throw new Error("HLS media playlist has a non-numeric duration");
    return { seconds: parsed.totalSeconds, mediaUrl: manifestUrl, segments: parsed.segmentDurations.length };
  }

  if (parsed.kind === "master") {
    if (parsed.variants.length === 0) throw new Error("HLS master playlist has no variants");
    const pick =
      opts.pickVariant ??
      ((variants: M3u8Variant[]): M3u8Variant => {
        const first = variants[0];
        if (!first) throw new Error("HLS master playlist has no variants");
        return first;
      });
    const chosen = pick(parsed.variants);
    const mediaUrl = resolveManifestUrl(chosen.uri, manifestUrl);
    const mediaText = await fetchText(mediaUrl, opts);
    const media = parseM3u8(mediaText);
    if (media.kind === "master") throw new Error("HLS variant is itself a master playlist");
    if (media.segmentDurations.length === 0) throw new Error("empty HLS media playlist (0 segments)");
    if (!Number.isFinite(media.totalSeconds)) throw new Error("HLS media playlist has a non-numeric duration");
    return { seconds: media.totalSeconds, mediaUrl, segments: media.segmentDurations.length, masterUrl: manifestUrl };
  }

  throw new Error("unrecognised HLS manifest");
}
