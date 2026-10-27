// MP4 duration from the `mvhd` box, read over HTTP Range without downloading the
// media payload. Port of the old tool's `_mvhd` / `mp4_seconds`, hardened with
// box-size / flags / range validation and extra fallback scans.

import type { HttpOptions } from "./http.js";
import { contentLength, fetchRange } from "./http.js";

/** Decoded movie-header-box fields. */
export interface MvhdInfo {
  /** Absolute offset of the `mvhd` fourcc. */
  offset: number;
  version: 0 | 1;
  timescale: number;
  duration: number;
  seconds: number;
  /** Box size as declared in the u32 at offset-4. */
  boxSize: number;
}

const MVHD = Buffer.from("mvhd", "latin1");

/**
 * Decode an `mvhd` box whose fourcc starts at `i`. v0: timescale u32@i+16,
 * duration u32@i+20; v1: timescale u32@i+24, duration u64@i+28. Returns null when
 * out of bounds, on an unknown version byte, or when timescale is 0.
 */
export function parseMvhd(buf: Buffer, i: number): MvhdInfo | null {
  if (i < 0 || i + 8 > buf.length) return null;
  const version = buf.readUInt8(i + 4);
  if (version !== 0 && version !== 1) return null;
  let timescale: number;
  let duration: number;
  if (version === 1) {
    if (i + 36 > buf.length) return null;
    timescale = buf.readUInt32BE(i + 24);
    duration = Number(buf.readBigUInt64BE(i + 28));
  } else {
    if (i + 24 > buf.length) return null;
    timescale = buf.readUInt32BE(i + 16);
    duration = buf.readUInt32BE(i + 20);
  }
  if (timescale === 0) return null;
  const boxSize = i >= 4 ? buf.readUInt32BE(i - 4) : 0;
  return { offset: i, version, timescale, duration, seconds: duration / timescale, boxSize };
}

/**
 * Validate that the `mvhd` fourcc at `i` is a real movie header: declared box size
 * 108 (v0) or 120 (v1) matching the version byte, zero flags, sane timescale and a
 * duration between 0 and 48h. Rejects random buffers that merely contain "mvhd".
 */
export function isPlausibleMvhd(buf: Buffer, i: number): boolean {
  if (i < 4) return false;
  const info = parseMvhd(buf, i);
  if (!info) return false;
  const expectedSize = info.version === 0 ? 108 : 120;
  if (info.boxSize !== expectedSize) return false;
  if (buf.readUInt8(i + 5) !== 0 || buf.readUInt8(i + 6) !== 0 || buf.readUInt8(i + 7) !== 0) return false;
  if (info.timescale < 1 || info.timescale > 100_000_000) return false;
  if (!(info.seconds > 0 && info.seconds <= 48 * 3600)) return false;
  return true;
}

/** All offsets of a plausible `mvhd` box in the buffer (not just the last one). */
export function findMvhdCandidates(buf: Buffer): number[] {
  const out: number[] = [];
  let from = 0;
  for (;;) {
    const idx = buf.indexOf(MVHD, from);
    if (idx < 0) break;
    if (isPlausibleMvhd(buf, idx)) out.push(idx);
    from = idx + 1;
  }
  return out;
}

/** A parsed ISO base-media box header. */
export interface BoxHeader {
  offset: number;
  type: string;
  /** Total box size, or null when the box extends to EOF (size field 0). */
  size: number | null;
  headerSize: number;
  /** Absolute offset of the next box, or null when this box runs to EOF. */
  next: number | null;
}

/**
 * Read an ISO box header at `offset`. size==1 → 64-bit largesize (headerSize 16);
 * size==0 → extends to EOF (next null); type 'uuid' → headerSize += 16. `absoluteBase`
 * is added to the reported offset/next so a buffer that does not start at file offset
 * 0 still reports absolute positions. Returns null if fewer than 8 bytes are available
 * or the size is smaller than the header.
 */
export function readBoxHeader(buf: Buffer, offset: number, absoluteBase = 0): BoxHeader | null {
  if (offset < 0 || offset + 8 > buf.length) return null;
  const size32 = buf.readUInt32BE(offset);
  const type = buf.toString("latin1", offset + 4, offset + 8);
  let headerSize = 8;
  let size: number | null;
  if (size32 === 1) {
    if (offset + 16 > buf.length) return null;
    size = Number(buf.readBigUInt64BE(offset + 8));
    headerSize = 16;
  } else if (size32 === 0) {
    size = null;
  } else {
    size = size32;
  }
  if (type === "uuid") headerSize += 16;
  if (size !== null && size < headerSize) return null;
  const next = size === null ? null : offset + size + absoluteBase;
  return { offset: offset + absoluteBase, type, size, headerSize, next };
}

/** Return the first plausible `mvhd` found anywhere in the buffer (head fast-path / tests). */
export function mp4DurationFromBuffer(buf: Buffer): MvhdInfo | null {
  const first = findMvhdCandidates(buf)[0];
  return first === undefined ? null : parseMvhd(buf, first);
}

/** Tunables for a networked MP4 probe. */
export interface Mp4ProbeOptions extends HttpOptions {
  headBytes?: number;
  maxMoovBytes?: number;
  maxTotalBytes?: number;
}

/** Result of a networked MP4 probe, including how the duration was found. */
export interface Mp4ProbeResult {
  seconds: number;
  totalBytes: number | null;
  bytesRead: number;
  via: "head" | "moov-range" | "after-mdat" | "tail-1mib" | "tail-5mib";
  mvhd: MvhdInfo;
}

function findBoxStart(buf: Buffer, type: string, from = 0): number | null {
  const needle = Buffer.from(type, "latin1");
  let f = from;
  for (;;) {
    const idx = buf.indexOf(needle, f);
    if (idx < 0) return null;
    if (idx >= 4) {
      const header = readBoxHeader(buf, idx - 4);
      if (header && header.type === type) return idx - 4;
    }
    f = idx + 1;
  }
}

function findPlausibleMvhdInRegion(buf: Buffer, start: number, endExclusive: number): number | null {
  const limit = Math.min(endExclusive, buf.length);
  let from = Math.max(0, start);
  for (;;) {
    const idx = buf.indexOf(MVHD, from);
    if (idx < 0 || idx >= limit) return null;
    if (isPlausibleMvhd(buf, idx)) return idx;
    from = idx + 1;
  }
}

function withOffset(info: MvhdInfo, base: number): MvhdInfo {
  return base === 0 ? info : { ...info, offset: info.offset + base };
}

function chooseTailCandidate(buf: Buffer, candidates: number[], base: number, total: number): number {
  const moov = Buffer.from("moov", "latin1");
  const eofRanges: Array<[number, number]> = [];
  let f = 0;
  for (;;) {
    const idx = buf.indexOf(moov, f);
    if (idx < 0) break;
    f = idx + 1;
    if (idx < 4) continue;
    const header = readBoxHeader(buf, idx - 4);
    if (!header || header.type !== "moov") continue;
    const boxStart = idx - 4;
    const boxEnd = header.size === null ? buf.length : boxStart + header.size;
    if (header.size === null || base + boxEnd === total) eofRanges.push([boxStart, boxEnd]);
  }
  for (const c of candidates) {
    for (const [s, e] of eofRanges) {
      if (c >= s && c < e) return c;
    }
  }
  const last = candidates[candidates.length - 1];
  return last ?? candidates[0] ?? 0;
}

/** Top-level box types a file may legitimately start with when it has no `ftyp`. */
const KNOWN_TOP_LEVEL_BOXES = new Set([
  "ftyp", "styp", "moov", "mdat", "free", "skip", "wide", "uuid", "moof", "mfra",
  "meta", "pdin", "sidx", "ssix", "emsg", "prft", "junk", "pnot",
]);

const TAIL_1MIB = 1024 * 1024;
const TAIL_5MIB = 5 * 1024 * 1024;
/** Smallest window worth fetching for an optional strategy (a moov header + mvhd is 116 bytes). */
const MIN_USEFUL_WINDOW = 512;

/**
 * Read an MP4's duration from metadata only. Walks the box structure in the head,
 * range-fetches the `moov` or the bytes after `mdat` when needed, and finally scans
 * the file tail (1 MiB then 5 MiB). Never reads more than `maxTotalBytes`: the
 * optional moov-range / after-mdat fetches are clamped to the remaining budget (while
 * reserving the first tail window), the tail scans throw if they would exceed it.
 * When the server ignores Range (200) the sequential bytes it streams are counted.
 */
export async function mp4DurationSeconds(url: string, opts: Mp4ProbeOptions = {}): Promise<Mp4ProbeResult> {
  const headBytes = opts.headBytes ?? 65536;
  const maxMoovBytes = opts.maxMoovBytes ?? 8 * 1024 * 1024;
  const maxTotalBytes = opts.maxTotalBytes ?? 16 * 1024 * 1024;
  let bytesRead = 0;
  // False once the server answered a Range request with 200: every later window then
  // costs a sequential read from byte 0 (fetchRange skips to the window itself).
  let rangeSupported = true;

  const remaining = (): number => maxTotalBytes - bytesRead;
  const costOf = (a: number, b: number): number => (rangeSupported ? b - a + 1 : b + 1);

  /** Fetch [a, b]; throws before issuing a request that would exceed the budget. */
  const range = async (a: number, b: number) => {
    if (costOf(a, b) > remaining()) {
      throw new Error(`mp4 probe would exceed maxTotalBytes (${maxTotalBytes})`);
    }
    const res = await fetchRange(url, a, b, opts);
    if (res.status === 200) rangeSupported = false;
    bytesRead += res.transferred;
    if (bytesRead > maxTotalBytes) throw new Error(`mp4 probe exceeded maxTotalBytes (${maxTotalBytes})`);
    return res;
  };

  /**
   * Fetch [a, b] for an optional strategy: clamp the window so the budget keeps room
   * for the first tail scan; null when nothing useful fits (the caller falls through).
   */
  const rangeClamped = async (a: number, b: number, total: number | null) => {
    const reserve = total !== null ? Math.min(TAIL_1MIB, total) : 0;
    const overhead = rangeSupported ? 0 : a; // bytes streamed before `a` on a 200
    const avail = remaining() - reserve - overhead;
    if (avail < MIN_USEFUL_WINDOW) return null;
    const end = Math.min(b, a + avail - 1);
    if (end < a) return null;
    return range(a, end);
  };

  // Step 1: head + total size.
  const head = await range(0, headBytes - 1);
  const headBuf = head.bytes;
  let total: number | null = head.total;
  if (total === null) total = await contentLength(url, opts);

  let found: { mvhd: MvhdInfo; via: Mp4ProbeResult["via"] } | null = null;

  // Step 2: entry point — ftyp box start, else first plausible moov in head, else
  // (old tool's `off = 0`) the start of the file when it begins with a known box.
  const ftyp = headBuf.indexOf(Buffer.from("ftyp", "latin1"));
  let start: number | null;
  if (ftyp >= 4) start = ftyp - 4;
  else start = findBoxStart(headBuf, "moov");
  if (start === null) {
    const first = readBoxHeader(headBuf, 0);
    if (first && KNOWN_TOP_LEVEL_BOXES.has(first.type)) start = 0;
  }

  // Step 3/4: walk boxes from the entry point.
  if (start !== null) {
    let off = start;
    let guard = 0;
    while (off + 8 <= headBuf.length && guard < 64) {
      guard++;
      const box = readBoxHeader(headBuf, off);
      if (!box) break;
      if (box.type === "moov") {
        const inHead = findPlausibleMvhdInRegion(headBuf, off, box.next ?? headBuf.length);
        if (inHead !== null) {
          const info = parseMvhd(headBuf, inHead);
          if (info) {
            found = { mvhd: info, via: "head" };
            break;
          }
        }
        // maxMoovBytes caps the fetch even when the moov size is known (mvhd sits first).
        const moovEnd = (box.next !== null ? Math.min(box.next, off + maxMoovBytes) : off + maxMoovBytes) - 1;
        const end = total !== null ? Math.min(total - 1, moovEnd) : moovEnd;
        if (end >= off) {
          const moov = await rangeClamped(off, end, total);
          const idx = moov ? findMvhdCandidates(moov.bytes)[0] : undefined;
          if (moov && idx !== undefined) {
            const info = parseMvhd(moov.bytes, idx);
            if (info) {
              found = { mvhd: withOffset(info, off), via: "moov-range" };
              break;
            }
          }
        }
        break;
      }
      if (box.type === "mdat") {
        if (box.next === null) break;
        const a = box.next;
        const end = total !== null ? Math.min(total - 1, a + 262143) : a + 262143;
        if (end >= a) {
          const after = await rangeClamped(a, end, total);
          const idx = after ? findMvhdCandidates(after.bytes)[0] : undefined;
          if (after && idx !== undefined) {
            const info = parseMvhd(after.bytes, idx);
            if (info) {
              found = { mvhd: withOffset(info, a), via: "after-mdat" };
              break;
            }
          }
        }
        break;
      }
      if (box.next === null || box.next <= off) break;
      off = box.next;
    }
  }

  // Step 5: tail scans.
  if (!found) {
    if (total === null) throw new Error("no size");
    const windows: Array<[number, Mp4ProbeResult["via"]]> = [
      [TAIL_1MIB, "tail-1mib"],
      [TAIL_5MIB, "tail-5mib"],
    ];
    for (const [win, via] of windows) {
      const a = Math.max(0, total - win);
      const tail = await range(a, total - 1);
      const candidates = findMvhdCandidates(tail.bytes);
      if (candidates.length > 0) {
        const idx = chooseTailCandidate(tail.bytes, candidates, a, total);
        const info = parseMvhd(tail.bytes, idx);
        if (info) {
          found = { mvhd: withOffset(info, a), via };
          break;
        }
      }
      if (a === 0) break;
    }
  }

  if (!found) throw new Error("mvhd not found");
  return { seconds: found.mvhd.seconds, totalBytes: total, bytesRead, via: found.via, mvhd: found.mvhd };
}
