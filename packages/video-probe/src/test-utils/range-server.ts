// Test-only HTTP helpers: a local server that serves byte ranges (with switchable
// misbehaviours) and records what it received, plus a fetch wrapper that rewrites
// remote hosts to that server while preserving headers (Referer/UA).

import http from "node:http";
import type { AddressInfo } from "node:net";

/** One request the server received (cookie value kept only for presence checks in tests). */
export interface RecordedRequest {
  url: string;
  method: string;
  range?: string;
  referer?: string;
  cookie?: string;
}

/** A custom response a file handler can return. */
export interface HandlerResponse {
  status?: number;
  body?: Buffer | string;
  contentType?: string;
  headers?: Record<string, string>;
}

/** A file is static bytes/text or a per-request handler. */
export type FileHandler = (req: http.IncomingMessage) => HandlerResponse;
export type FileValue = Buffer | string | FileHandler;

/** How the server treats Range requests for binary files. */
export type RangeMode = "range" | "ignore-range" | "gzip-label" | "no-content-range";

/** A running test server. */
export interface RangeServer {
  url: string;
  close(): Promise<void>;
  requests: RecordedRequest[];
}

function contentTypeFor(path: string, isText: boolean): string {
  if (path.endsWith(".m3u8")) return "application/vnd.apple.mpegurl";
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  return isText ? "text/plain; charset=utf-8" : "application/octet-stream";
}

function parseRange(header: string | undefined, size: number): { start: number; end: number } | null {
  if (!header) return null;
  const m = /bytes=(\d+)-(\d*)/.exec(header);
  if (!m || m[1] === undefined) return null;
  const start = Number(m[1]);
  const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start < 0) return null;
  return { start, end };
}

/**
 * Start a local HTTP server serving the given files (keyed by pathname). Binary files
 * honour Range per `mode`; text files are served whole with a content type. Resolves to
 * the base URL, a close() that force-closes sockets, and the recorded request log.
 */
export async function startRangeServer(files: Record<string, FileValue>, mode: RangeMode = "range"): Promise<RangeServer> {
  const requests: RecordedRequest[] = [];

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const record: RecordedRequest = { url: rawUrl, method: req.method ?? "GET" };
    const range = req.headers["range"];
    const referer = req.headers["referer"];
    const cookie = req.headers["cookie"];
    if (typeof range === "string") record.range = range;
    if (typeof referer === "string") record.referer = referer;
    if (typeof cookie === "string") record.cookie = cookie;
    requests.push(record);

    const pathname = new URL(rawUrl, "http://localhost").pathname;
    const entry = files[pathname];
    const isHead = (req.method ?? "GET").toUpperCase() === "HEAD";

    if (entry === undefined) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end(isHead ? undefined : "not found");
      return;
    }

    if (typeof entry === "function") {
      const r = entry(req);
      const body = typeof r.body === "string" ? Buffer.from(r.body, "utf8") : (r.body ?? Buffer.alloc(0));
      const headers: Record<string, string> = {
        "Content-Type": r.contentType ?? contentTypeFor(pathname, true),
        "Content-Length": String(body.length),
        ...(r.headers ?? {}),
      };
      res.writeHead(r.status ?? 200, headers);
      res.end(isHead ? undefined : body);
      return;
    }

    const isText = typeof entry === "string";
    const buffer = isText ? Buffer.from(entry, "utf8") : entry;
    const contentType = contentTypeFor(pathname, isText);

    if (isHead) {
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(buffer.length),
        "Accept-Ranges": "bytes",
      });
      res.end();
      return;
    }

    // Text files are fetched without Range; serve them whole.
    if (isText) {
      res.writeHead(200, { "Content-Type": contentType, "Content-Length": String(buffer.length) });
      res.end(buffer);
      return;
    }

    const parsed = mode === "ignore-range" ? null : parseRange(range, buffer.length);
    if (!parsed) {
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(buffer.length),
        "Accept-Ranges": "bytes",
      });
      res.end(buffer);
      return;
    }

    const slice = buffer.subarray(parsed.start, parsed.end + 1);
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(slice.length),
      "Accept-Ranges": "bytes",
    };
    if (mode === "range") headers["Content-Range"] = `bytes ${parsed.start}-${parsed.end}/${buffer.length}`;
    if (mode === "gzip-label") {
      headers["Content-Range"] = `bytes ${parsed.start}-${parsed.end}/${buffer.length}`;
      headers["Content-Encoding"] = "gzip"; // mislabelled: body is still identity
    }
    // mode 'no-content-range' intentionally omits Content-Range.
    res.writeHead(206, headers);
    res.end(slice);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${addr.port}`;

  return {
    url,
    requests,
    close(): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

/**
 * Wrap a fetch so requests to mapped hosts go to a local server instead, keeping the
 * path, query and all headers (Referer/UA) intact. Keys are hostnames (optionally with
 * port); values are the local base URL, e.g. { 'iframe.mediadelivery.net': 'http://127.0.0.1:PORT' }.
 */
export function hostRewritingFetch(map: Record<string, string>, base: typeof fetch = fetch): typeof fetch {
  const rewrite = (original: string): string => {
    const u = new URL(original);
    const target = map[u.host] ?? map[u.hostname];
    if (target) {
      const t = new URL(target);
      u.protocol = t.protocol;
      u.host = t.host;
    }
    return u.toString();
  };
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (input instanceof Request) {
      // The Request copy constructor keeps method, headers and body; only the URL changes.
      return base(new Request(rewrite(input.url), input), init);
    }
    if (typeof input === "string" || input instanceof URL) return base(rewrite(input.toString()), init);
    throw new TypeError("hostRewritingFetch: input must be a string, URL or Request");
  }) as typeof fetch;
}
