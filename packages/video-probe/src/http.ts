// Cookie-free HTTP helpers for reading video metadata over the network.
// These fetches never carry site cookies (same as the old Python tool).
// `Accept-Encoding: identity` is always sent so that byte offsets from Range
// requests stay meaningful.
//
// Timing model (mirrors the old urllib calls in course_duration.py):
//   - timeoutMs bounds the wait for the response headers and, for Range reads,
//     the idle gap between two body chunks (the old per-operation socket timeout).
//     It is disarmed as soon as the headers arrive so a slow-but-flowing body is
//     never aborted by it.
//   - readDeadlineMs bounds the whole Range body read (the old `deadline` loop);
//     when it expires the bytes read so far are returned if there are any.
// Every timer is enforced through an AbortController so sockets are released.

/** Default desktop-Chrome UA string, identical to the old tool. */
export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

/** Default cap on a text body; manifests and embed pages are a few KB to a few hundred KB. */
export const DEFAULT_MAX_TEXT_BYTES = 8 * 1024 * 1024;

/**
 * When a server answers a Range request with 200 the window is reached by streaming
 * from byte 0 and discarding; a window that ends beyond this cap is refused instead.
 */
export const MAX_SEQUENTIAL_READ_BYTES = 32 * 1024 * 1024;

/** Options shared by every network helper in this package. */
export interface HttpOptions {
  referer?: string;
  userAgent?: string;
  headers?: Record<string, string>;
  /**
   * Per-request timeout in ms: the wait for response headers and (Range reads) the
   * idle gap between body chunks; default 45_000 for text, 25_000 for range.
   */
  timeoutMs?: number;
  /** Range-only wall-clock budget for the body read; default 30_000. Returns what was read if > 0 bytes. */
  readDeadlineMs?: number;
  /** Total attempts; default 3. */
  retries?: number;
  /** Injectable fetch implementation (tests rewrite hosts to a local server). */
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  log?: (msg: string) => void;
  /** fetchText only: maximum body size in bytes (default 8 MiB); larger bodies throw without retry. */
  maxTextBytes?: number;
}

/** Drop the query string / fragment of a URL so signed tokens never reach logs, errors or reports. */
export function redactUrl(url: string): string {
  const cut = url.search(/[?#]/);
  if (cut < 0) return url;
  return `${url.slice(0, cut)}${url.charAt(cut)}[redacted]`;
}

/** Error carrying the HTTP status (and Retry-After when the server sent one). The URL is redacted. */
export class HttpError extends Error {
  readonly status: number;
  /** The request URL with its query string redacted. */
  readonly url: string;
  retryAfterMs?: number;
  constructor(message: string, status: number, url: string, retryAfterMs?: number) {
    const safeUrl = redactUrl(url);
    // Safety net: never let the raw URL (possibly carrying a token) survive in the message.
    super(safeUrl === url ? message : message.split(url).join(safeUrl));
    this.name = "HttpError";
    this.status = status;
    this.url = safeUrl;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

/** Parse a response's Retry-After header into milliseconds (delta-seconds or HTTP date). */
export function retryAfterMs(res: Response): number | undefined {
  const raw = res.headers.get("retry-after");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const when = Date.parse(trimmed);
  if (Number.isFinite(when)) return Math.max(0, when - Date.now());
  return undefined;
}

interface RequestTimer {
  signal: AbortSignal;
  /** Stop the headers timer; the body phase has its own idle/deadline timing. */
  disarm(): void;
  /** Abort the in-flight request (releases the socket when a body is abandoned early). */
  abort(reason: Error): void;
  /** Disarm and detach from the caller's signal. */
  cleanup(): void;
}

function startTimer(opts: HttpOptions, timeoutMs: number): RequestTimer {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined = setTimeout(
    () => controller.abort(new Error(`timeout after ${timeoutMs} ms`)),
    timeoutMs,
  );
  const external = opts.signal;
  const onExternal = () => controller.abort(external?.reason);
  if (external) {
    if (external.aborted) controller.abort(external.reason);
    else external.addEventListener("abort", onExternal, { once: true });
  }
  const disarm = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    signal: controller.signal,
    disarm,
    abort(reason: Error): void {
      disarm();
      if (!controller.signal.aborted) controller.abort(reason);
    },
    cleanup(): void {
      disarm();
      if (external) external.removeEventListener("abort", onExternal);
    },
  };
}

/**
 * Build the request headers case-insensitively: caller headers first, then the
 * derived UA / Referer, then the enforced ones (Range, Accept-Encoding), which
 * always win whatever key case the caller used.
 */
function buildHeaders(opts: HttpOptions, enforced: Record<string, string>): Headers {
  const headers = new Headers();
  headers.set("User-Agent", DEFAULT_USER_AGENT);
  if (opts.headers) {
    for (const [k, v] of Object.entries(opts.headers)) headers.set(k, v);
  }
  if (opts.userAgent) headers.set("User-Agent", opts.userAgent);
  if (opts.referer) headers.set("Referer", opts.referer);
  for (const [k, v] of Object.entries(enforced)) headers.set(k, v);
  return headers;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

async function drainBody(res: Response): Promise<void> {
  try {
    if (res.body) await res.body.cancel();
  } catch {
    // ignore
  }
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e));
}

type AttemptResult<T> =
  | { done: true; value: T }
  | { done: false; retryable: boolean; error: Error; retryAfter?: number };

async function runWithRetry<T>(
  retries: number,
  backoffFactorMs: number,
  attempt: (i: number) => Promise<AttemptResult<T>>,
): Promise<T> {
  const total = Math.max(1, retries);
  let lastError: Error | undefined;
  for (let i = 0; i < total; i++) {
    const result = await attempt(i);
    if (result.done) return result.value;
    lastError = result.error;
    if (!result.retryable || i === total - 1) throw result.error;
    const wait = result.retryAfter !== undefined ? Math.min(result.retryAfter, 10_000) : backoffFactorMs * (i + 1);
    await sleep(wait);
  }
  throw lastError ?? new Error("request failed");
}

const TIMED_OUT: unique symbol = Symbol("timed-out");

/**
 * Race one chunk read against a timer. On timeout the pending read is left to settle
 * silently (reader.cancel() resolves it) so no rejection escapes.
 */
function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number,
): Promise<ReadableStreamReadResult<Uint8Array> | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, ms));
    reader.read().then(
      (r) => {
        clearTimeout(timer);
        resolve(r);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(toError(e));
      },
    );
  });
}

function cancelQuietly(reader: ReadableStreamDefaultReader<Uint8Array>): void {
  reader.cancel().catch(() => undefined);
}

/** Read a whole text body with a byte cap (undici's res.text() is unbounded). */
async function readTextBody(res: Response, maxBytes: number, url: string): Promise<string> {
  const decoder = new TextDecoder("utf-8");
  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) throw new HttpError(`response too large (> ${maxBytes} bytes) for ${url}`, res.status, url);
    return decoder.decode(ab);
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let received = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (received > maxBytes) {
        throw new HttpError(`response too large (> ${maxBytes} bytes) for ${url}`, res.status, url);
      }
      chunks.push(Buffer.from(value));
    }
    complete = true;
  } finally {
    if (!complete) cancelQuietly(reader);
  }
  return decoder.decode(Buffer.concat(chunks));
}

/** GET a URL and return its body as UTF-8 text. Retries network errors / 429 / 503 / other 5xx. */
export async function fetchText(url: string, opts: HttpOptions = {}): Promise<string> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const maxBytes = opts.maxTextBytes ?? DEFAULT_MAX_TEXT_BYTES;
  const headers = buildHeaders(opts, { "Accept-Encoding": "identity" });
  return runWithRetry<string>(opts.retries ?? 3, 600, async () => {
    // For text the whole request (headers + body) is bounded by timeoutMs.
    const timer = startTimer(opts, timeoutMs);
    try {
      const res = await fetchImpl(url, { headers, signal: timer.signal, redirect: "follow" });
      if (res.status >= 200 && res.status < 300) {
        const value = await readTextBody(res, maxBytes, url);
        return { done: true, value };
      }
      await drainBody(res);
      const error = new HttpError(`HTTP ${res.status} for ${url}`, res.status, url, retryAfterMs(res));
      if (res.status === 429 || res.status === 503) {
        const r: AttemptResult<string> = { done: false, retryable: true, error };
        if (error.retryAfterMs !== undefined) r.retryAfter = error.retryAfterMs;
        return r;
      }
      if (res.status >= 400 && res.status < 500) return { done: false, retryable: false, error };
      return { done: false, retryable: true, error };
    } catch (e) {
      const error = toError(e);
      if (error instanceof HttpError) {
        // Thrown by readTextBody (body too large): release the socket, never retry.
        timer.abort(error);
        return { done: false, retryable: false, error };
      }
      return { done: false, retryable: !opts.signal?.aborted, error };
    } finally {
      timer.cleanup();
    }
  });
}

/** Result of a Range read: the bytes, the full resource size (if known), and the status seen. */
export interface RangeResult {
  bytes: Buffer;
  total: number | null;
  status: 200 | 206;
  /**
   * Bytes actually received from the network for this response, including the bytes
   * skipped when a server ignored Range (status 200) and any truncated overshoot.
   */
  transferred: number;
}

interface ContentRange {
  start: number | null;
  end: number | null;
  total: number | null;
}

function parseContentRange(value: string | null): ContentRange {
  const none: ContentRange = { start: null, end: null, total: null };
  if (!value) return none;
  const m = /^\s*bytes\s+(?:(\d+)\s*-\s*(\d+)|\*)\s*\/\s*(\d+|\*)\s*$/i.exec(value);
  if (m) {
    return {
      start: m[1] !== undefined ? Number(m[1]) : null,
      end: m[2] !== undefined ? Number(m[2]) : null,
      total: m[3] !== undefined && m[3] !== "*" ? Number(m[3]) : null,
    };
  }
  // Lenient fallback: at least recover the total from `.../<total>`.
  const t = /\/\s*(\d+)\s*$/.exec(value.trim());
  return { start: null, end: null, total: t?.[1] !== undefined ? Number(t[1]) : null };
}

function readContentLength(value: string | null): number | null {
  return value !== null && /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
}

type StopReason = "eof" | "enough" | "deadline" | "idle";

interface RangeBody {
  bytes: Buffer;
  transferred: number;
  stop: StopReason;
}

/**
 * Read a Range body: discard the first `skip` bytes (200 responses), collect at most
 * `want` bytes, give up on a chunk gap longer than `idleMs`, and stop at `deadlineMs`
 * keeping what was collected. Cancels the stream whenever it stops early.
 */
async function readRangeBody(
  res: Response,
  skip: number,
  want: number,
  idleMs: number,
  deadlineMs: number,
): Promise<RangeBody> {
  if (!res.body) {
    const whole = Buffer.from(await res.arrayBuffer());
    return { bytes: whole.subarray(skip, skip + want), transferred: whole.length, stop: "eof" };
  }
  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let transferred = 0;
  let skipped = 0;
  let collected = 0;
  let stop: StopReason = "eof";
  const startedAt = Date.now();
  try {
    for (;;) {
      const remaining = deadlineMs - (Date.now() - startedAt);
      if (remaining <= 0) {
        stop = "deadline";
        break;
      }
      const r = await readChunk(reader, Math.min(idleMs, remaining));
      if (r === TIMED_OUT) {
        stop = Date.now() - startedAt >= deadlineMs ? "deadline" : "idle";
        break;
      }
      if (r.done) break;
      let piece: Uint8Array = r.value;
      transferred += piece.length;
      if (skipped < skip) {
        const need = skip - skipped;
        if (piece.length <= need) {
          skipped += piece.length;
          continue;
        }
        piece = piece.subarray(need);
        skipped = skip;
      }
      const room = want - collected;
      if (piece.length >= room) {
        chunks.push(Buffer.from(piece.subarray(0, room)));
        collected += room;
        stop = "enough";
        break;
      }
      chunks.push(Buffer.from(piece));
      collected += piece.length;
    }
  } finally {
    if (stop !== "eof") cancelQuietly(reader);
  }
  return { bytes: Buffer.concat(chunks), transferred, stop };
}

/**
 * GET a byte range. On 206 the Content-Range is validated (first-byte-pos must equal
 * `start`) and its total parsed; the body is read up to end-start+1 bytes and the
 * stream cancelled beyond that. On 200 (server ignored Range) the first `start`
 * bytes are skipped and only (end-start+1) bytes collected, bounded by
 * MAX_SEQUENTIAL_READ_BYTES. Throws on a non-identity Content-Encoding (undici would
 * have silently decompressed) and on 416; retries 429/503 (Retry-After) and network
 * errors. A body stalled for timeoutMs is a retryable timeout; a body still flowing
 * at readDeadlineMs is returned partially.
 */
export async function fetchRange(
  url: string,
  start: number,
  end: number,
  opts: HttpOptions = {},
): Promise<RangeResult> {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start) {
    throw new RangeError(`invalid byte range ${start}-${end}`);
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const readDeadlineMs = opts.readDeadlineMs ?? 30_000;
  const want = end - start + 1;
  const headers = buildHeaders(opts, {
    "Accept-Encoding": "identity",
    Range: `bytes=${start}-${end}`,
  });
  return runWithRetry<RangeResult>(opts.retries ?? 3, 700, async () => {
    const timer = startTimer(opts, timeoutMs);
    try {
      const res = await fetchImpl(url, { headers, signal: timer.signal, redirect: "follow" });
      // Headers arrived: the body phase is timed by idle gap + deadline instead.
      timer.disarm();

      // Status handling first, so a compressed 429/503 error page is still retried.
      if (res.status === 416) {
        await drainBody(res);
        return {
          done: false,
          retryable: false,
          error: new HttpError(`HTTP 416 (range not satisfiable) for ${url}`, 416, url),
        };
      }
      if (res.status === 429 || res.status === 503) {
        await drainBody(res);
        const error = new HttpError(`HTTP ${res.status} for ${url}`, res.status, url, retryAfterMs(res));
        const r: AttemptResult<RangeResult> = { done: false, retryable: true, error };
        if (error.retryAfterMs !== undefined) r.retryAfter = error.retryAfterMs;
        return r;
      }
      if (res.status !== 206 && res.status !== 200) {
        await drainBody(res);
        const error = new HttpError(`HTTP ${res.status} for ${url}`, res.status, url);
        return { done: false, retryable: res.status >= 500, error };
      }
      const encoding = res.headers.get("content-encoding");
      if (encoding && encoding.toLowerCase() !== "identity") {
        await drainBody(res);
        return {
          done: false,
          retryable: false,
          error: new HttpError(`unexpected Content-Encoding '${encoding}' for ${url}`, res.status, url),
        };
      }

      const status: 200 | 206 = res.status === 206 ? 206 : 200;
      let total: number | null;
      let skip = 0;
      if (status === 206) {
        const cr = parseContentRange(res.headers.get("content-range"));
        if (cr.start !== null && cr.start !== start) {
          await drainBody(res);
          return {
            done: false,
            retryable: false,
            error: new HttpError(
              `Content-Range mismatch for ${url}: asked bytes=${start}-${end}, got ${cr.start}-${cr.end ?? "?"}`,
              206,
              url,
            ),
          };
        }
        total = cr.total;
      } else {
        total = readContentLength(res.headers.get("content-length"));
        skip = start;
        if (total !== null && start >= total) {
          await drainBody(res);
          return {
            done: false,
            retryable: false,
            error: new HttpError(
              `range bytes=${start}-${end} starts beyond the ${total}-byte resource (server ignored Range) for ${url}`,
              200,
              url,
            ),
          };
        }
        if (start + want > MAX_SEQUENTIAL_READ_BYTES) {
          await drainBody(res);
          return {
            done: false,
            retryable: false,
            error: new HttpError(
              `server ignored Range and bytes=${start}-${end} lies beyond the ${MAX_SEQUENTIAL_READ_BYTES}-byte sequential-read cap for ${url}`,
              200,
              url,
            ),
          };
        }
      }

      const body = await readRangeBody(res, skip, want, timeoutMs, readDeadlineMs);
      if (body.stop !== "eof") timer.abort(new Error("range read finished early"));
      if (body.stop === "idle") {
        return {
          done: false,
          retryable: true,
          error: new Error(`timeout: no data for ${timeoutMs} ms while reading ${redactUrl(url)}`),
        };
      }
      if (body.bytes.length === 0) {
        return { done: false, retryable: true, error: new Error(`empty range response for ${redactUrl(url)}`) };
      }
      return { done: true, value: { bytes: body.bytes, total, status, transferred: body.transferred } };
    } catch (e) {
      const error = toError(e);
      return { done: false, retryable: !opts.signal?.aborted, error };
    } finally {
      timer.cleanup();
    }
  });
}

/** Resolve the full size of a resource via HEAD, falling back to a GET Range 0-0. */
export async function contentLength(url: string, opts: HttpOptions = {}): Promise<number | null> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const headers = buildHeaders(opts, { "Accept-Encoding": "identity" });
  try {
    const timer = startTimer(opts, timeoutMs);
    try {
      const res = await fetchImpl(url, { method: "HEAD", headers, signal: timer.signal, redirect: "follow" });
      const cl = readContentLength(res.headers.get("content-length"));
      await drainBody(res);
      if (res.status >= 200 && res.status < 300 && cl !== null) return cl;
    } finally {
      timer.cleanup();
    }
  } catch {
    // fall through to range fallback
  }
  try {
    const res = await fetchRange(url, 0, 0, opts);
    return res.total;
  } catch {
    return null;
  }
}
