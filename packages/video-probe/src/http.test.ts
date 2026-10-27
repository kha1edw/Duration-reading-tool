import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

import { contentLength, fetchRange, fetchText, HttpError, redactUrl, retryAfterMs } from "./http.js";
import { hostRewritingFetch, startRangeServer } from "./test-utils/range-server.js";

interface RawServer {
  url: string;
  close(): Promise<void>;
}

/** A bare node:http server for misbehaving-response scenarios. */
async function listen(handler: http.RequestListener): Promise<RawServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

test("retryAfterMs parses delta-seconds and HTTP-date", () => {
  assert.equal(retryAfterMs(new Response(null, { headers: { "Retry-After": "5" } })), 5000);
  assert.equal(retryAfterMs(new Response(null, {})), undefined);
  const future = new Date(Date.now() + 2000).toUTCString();
  const ms = retryAfterMs(new Response(null, { headers: { "Retry-After": future } }));
  assert.ok(ms !== undefined && ms > 1000 && ms <= 2000);
});

test("fetchRange parses a 206 Content-Range", async () => {
  const data = Buffer.alloc(1000);
  for (let i = 0; i < data.length; i++) data[i] = i % 256;
  const server = await startRangeServer({ "/f.bin": data }, "range");
  try {
    const res = await fetchRange(`${server.url}/f.bin`, 10, 29);
    assert.equal(res.status, 206);
    assert.equal(res.total, 1000);
    assert.equal(res.bytes.length, 20);
    assert.deepEqual(res.bytes, data.subarray(10, 30));
  } finally {
    await server.close();
  }
});

test("fetchRange on a 200 reads only the requested length then stops", async () => {
  const data = Buffer.alloc(100_000, 0x41);
  const server = await startRangeServer({ "/big.bin": data }, "ignore-range");
  try {
    const res = await fetchRange(`${server.url}/big.bin`, 0, 99);
    assert.equal(res.status, 200);
    assert.equal(res.bytes.length, 100);
    assert.equal(res.total, 100_000); // from Content-Length
  } finally {
    await server.close();
  }
});

test("fetchRange rejects a non-identity Content-Encoding", async () => {
  const data = Buffer.alloc(100, 0x42);
  const server = await startRangeServer({ "/g.bin": data }, "gzip-label");
  try {
    await assert.rejects(fetchRange(`${server.url}/g.bin`, 0, 9, { retries: 1 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.match(err.message, /content-encoding/i);
      return true;
    });
  } finally {
    await server.close();
  }
});

test("fetchRange retries 503 honouring Retry-After, then succeeds", async () => {
  let calls = 0;
  const server = await startRangeServer(
    {
      "/r.bin": () => {
        calls++;
        if (calls < 3) return { status: 503, headers: { "Retry-After": "0" }, body: "busy" };
        return { status: 200, body: Buffer.alloc(16, 0x43) };
      },
    },
    "range",
  );
  try {
    const t0 = Date.now();
    const res = await fetchRange(`${server.url}/r.bin`, 0, 15, { retries: 5 });
    const elapsed = Date.now() - t0;
    assert.equal(calls, 3);
    assert.equal(res.bytes.length, 16);
    // Retry-After: 0 must actually be honoured: the default backoff would have slept 700 + 1400 ms.
    assert.ok(elapsed < 600, `expected the Retry-After wait, took ${elapsed} ms`);
  } finally {
    await server.close();
  }
});

test("fetchRange throws on 4xx without retrying", async () => {
  let calls = 0;
  const server = await startRangeServer(
    {
      "/nf.bin": () => {
        calls++;
        return { status: 404, body: "nope" };
      },
    },
    "range",
  );
  try {
    await assert.rejects(fetchRange(`${server.url}/nf.bin`, 0, 9, { retries: 3 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 404);
      return true;
    });
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
});

test("fetchRange times out and rejects", async () => {
  const server = http.createServer(() => {
    // never respond
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  try {
    await assert.rejects(
      fetchRange(`http://127.0.0.1:${addr.port}/hang`, 0, 9, { timeoutMs: 100, retries: 1 }),
      /timeout/,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("fetchText returns the body and sends Accept-Encoding identity + Referer", async () => {
  const server = await startRangeServer({ "/page.html": "<html>hi</html>" }, "range");
  try {
    const text = await fetchText(`${server.url}/page.html`, { referer: "https://example.test/" });
    assert.equal(text, "<html>hi</html>");
    const req = server.requests.at(-1);
    assert.equal(req?.referer, "https://example.test/");
  } finally {
    await server.close();
  }
});

test("fetchText throws HttpError on 4xx", async () => {
  const server = await startRangeServer(
    { "/x": () => ({ status: 403, body: "forbidden" }) },
    "range",
  );
  try {
    await assert.rejects(fetchText(`${server.url}/x`, { retries: 2 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 403);
      return true;
    });
  } finally {
    await server.close();
  }
});

test("contentLength uses HEAD", async () => {
  const data = Buffer.alloc(4242, 0x44);
  const server = await startRangeServer({ "/sized.bin": data }, "range");
  try {
    const len = await contentLength(`${server.url}/sized.bin`);
    assert.equal(len, 4242);
    assert.ok(server.requests.some((r) => r.method.toUpperCase() === "HEAD"));
  } finally {
    await server.close();
  }
});

test("contentLength falls back to a GET Range when HEAD fails", async () => {
  const total = 54321;
  const server = http.createServer((req, res) => {
    if ((req.method ?? "GET").toUpperCase() === "HEAD") {
      res.writeHead(405);
      res.end();
      return;
    }
    const start = 0;
    const end = 0;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": "1",
    });
    res.end(Buffer.alloc(1, 0x45));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as AddressInfo;
  try {
    const len = await contentLength(`http://127.0.0.1:${addr.port}/x.bin`);
    assert.equal(len, total);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// ---------------------------------------------------------------- 200 (server ignored Range)

test("fetchRange on a 200 with start > 0 skips to the requested window", async () => {
  const data = Buffer.alloc(5000);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const server = await startRangeServer({ "/f.bin": data }, "ignore-range");
  try {
    const res = await fetchRange(`${server.url}/f.bin`, 1000, 1019);
    assert.equal(res.status, 200);
    assert.equal(res.total, 5000);
    assert.deepEqual(res.bytes, data.subarray(1000, 1020));
    // the bytes streamed before the window count as transferred
    assert.ok(res.transferred >= 1020, `transferred=${res.transferred}`);
    assert.ok(res.transferred <= 5000);
  } finally {
    await server.close();
  }
});

test("fetchRange on a 200 refuses a window beyond the resource size without retrying", async () => {
  const server = await startRangeServer({ "/small.bin": Buffer.alloc(100, 1) }, "ignore-range");
  try {
    await assert.rejects(fetchRange(`${server.url}/small.bin`, 500, 509, { retries: 3 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 200);
      assert.match(err.message, /ignored Range/);
      return true;
    });
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

test("fetchRange on a 200 refuses a window beyond the sequential-read cap", async () => {
  let calls = 0;
  const server = await listen((_req, res) => {
    calls++;
    res.writeHead(200, { "Content-Type": "application/octet-stream" }); // chunked, no length
    res.write(Buffer.alloc(1024, 2));
    // never ends: the client must give up without draining
  });
  try {
    const start = 40 * 1024 * 1024;
    await assert.rejects(fetchRange(`${server.url}/endless`, start, start + 9, { retries: 2 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.match(err.message, /sequential-read cap/);
      return true;
    });
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------- body timing

test("fetchRange returns the partial body when readDeadlineMs expires on a stalled body", async () => {
  const server = await listen((_req, res) => {
    res.writeHead(206, { "Content-Range": "bytes 0-99999/100000", "Content-Length": "100000" });
    res.write(Buffer.alloc(10, 1));
    // stall forever
  });
  try {
    const t0 = Date.now();
    const res = await fetchRange(`${server.url}/stall`, 0, 99999, { timeoutMs: 400, readDeadlineMs: 150, retries: 1 });
    const elapsed = Date.now() - t0;
    assert.equal(res.bytes.length, 10);
    assert.equal(res.status, 206);
    assert.ok(elapsed >= 100 && elapsed < 380, `deadline should win over the idle timer, took ${elapsed} ms`);
  } finally {
    await server.close();
  }
});

test("fetchRange keeps reading a trickling body (idle timer does not fire while data flows) and returns it at the deadline", async () => {
  const server = await listen((_req, res) => {
    res.writeHead(206, { "Content-Range": "bytes 0-999999/1000000", "Content-Length": "1000000" });
    const timer = setInterval(() => res.write(Buffer.alloc(1024, 3)), 20);
    res.on("close", () => clearInterval(timer));
  });
  try {
    const t0 = Date.now();
    const res = await fetchRange(`${server.url}/trickle`, 0, 999999, { timeoutMs: 80, readDeadlineMs: 250, retries: 1 });
    const elapsed = Date.now() - t0;
    assert.ok(res.bytes.length >= 4096, `expected several chunks, got ${res.bytes.length}`);
    assert.ok(res.bytes.length < 1000000);
    assert.ok(elapsed >= 200 && elapsed < 700, `took ${elapsed} ms`);
  } finally {
    await server.close();
  }
});

test("fetchRange treats a body stalled for timeoutMs as a retryable timeout", async () => {
  let calls = 0;
  const server = await listen((_req, res) => {
    calls++;
    res.writeHead(206, { "Content-Range": "bytes 0-99999/100000", "Content-Length": "100000" });
    res.write(Buffer.alloc(10, 1));
  });
  try {
    await assert.rejects(
      fetchRange(`${server.url}/stall`, 0, 99999, { timeoutMs: 100, readDeadlineMs: 5000, retries: 2 }),
      /timeout/,
    );
    assert.equal(calls, 2, "a stalled body is retried like the old socket timeout");
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------- status / encoding / Content-Range

test("fetchRange retries a 503 even when its error page is labelled gzip", async () => {
  let calls = 0;
  const server = await startRangeServer(
    {
      "/r.bin": () => {
        calls++;
        if (calls < 2) return { status: 503, headers: { "Retry-After": "0", "Content-Encoding": "gzip" }, body: "busy" };
        return { status: 200, body: Buffer.alloc(16, 0x43) };
      },
    },
    "range",
  );
  try {
    const res = await fetchRange(`${server.url}/r.bin`, 0, 15, { retries: 5 });
    assert.equal(calls, 2);
    assert.equal(res.bytes.length, 16);
  } finally {
    await server.close();
  }
});

test("fetchRange truncates an oversized 206 body to the requested window and stops reading", async () => {
  const big = Buffer.alloc(4 * 1024 * 1024);
  for (let i = 0; i < 200; i++) big[i] = i;
  const server = await listen((_req, res) => {
    res.writeHead(206, { "Content-Range": "bytes 0-99/100000000", "Content-Length": String(big.length) });
    res.end(big);
  });
  try {
    const res = await fetchRange(`${server.url}/over`, 0, 99);
    assert.equal(res.status, 206);
    assert.equal(res.bytes.length, 100);
    assert.deepEqual(res.bytes, big.subarray(0, 100));
    assert.ok(res.transferred < 1024 * 1024, `should stop early, transferred ${res.transferred}`);
  } finally {
    await server.close();
  }
});

test("fetchRange rejects a 206 whose Content-Range start differs from the request", async () => {
  let calls = 0;
  const server = await listen((_req, res) => {
    calls++;
    res.writeHead(206, { "Content-Range": "bytes 0-19/1000", "Content-Length": "20" });
    res.end(Buffer.alloc(20, 9));
  });
  try {
    await assert.rejects(fetchRange(`${server.url}/shifted`, 10, 29, { retries: 3 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 206);
      assert.match(err.message, /Content-Range mismatch/);
      return true;
    });
    assert.equal(calls, 1);
  } finally {
    await server.close();
  }
});

// ---------------------------------------------------------------- redaction / size cap / headers

test("redactUrl drops the query string and fragment", () => {
  assert.equal(redactUrl("https://h.test/p/playlist.m3u8?token=SECRET&expires=1"), "https://h.test/p/playlist.m3u8?[redacted]");
  assert.equal(redactUrl("https://h.test/p#frag"), "https://h.test/p#[redacted]");
  assert.equal(redactUrl("https://h.test/plain"), "https://h.test/plain");
});

test("HttpError never carries a signed query in its message or url", async () => {
  const server = await startRangeServer({}, "range"); // everything 404s
  try {
    await assert.rejects(
      fetchRange(`${server.url}/g/playlist.m3u8?token=SECRET_TOKEN_VALUE&expires=1800000000`, 0, 9, { retries: 1 }),
      (err: unknown) => {
        assert.ok(err instanceof HttpError);
        assert.equal(err.status, 404);
        assert.ok(!err.message.includes("SECRET_TOKEN_VALUE"), err.message);
        assert.ok(!err.url.includes("SECRET_TOKEN_VALUE"), err.url);
        assert.match(err.message, /playlist\.m3u8\?\[redacted\]/);
        return true;
      },
    );
    await assert.rejects(fetchText(`${server.url}/x.html?token=SECRET_TOKEN_VALUE`, { retries: 1 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.ok(!err.message.includes("SECRET_TOKEN_VALUE"), err.message);
      return true;
    });
  } finally {
    await server.close();
  }
});

test("fetchText rejects a body larger than maxTextBytes without retrying", async () => {
  let calls = 0;
  const server = await listen((_req, res) => {
    calls++;
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(Buffer.alloc(5000, 0x61));
  });
  try {
    await assert.rejects(fetchText(`${server.url}/big.txt`, { maxTextBytes: 1024, retries: 3 }), (err: unknown) => {
      assert.ok(err instanceof HttpError);
      assert.match(err.message, /too large/);
      return true;
    });
    assert.equal(calls, 1);
    const ok = await fetchText(`${server.url}/big.txt`, { maxTextBytes: 5000 });
    assert.equal(ok.length, 5000);
  } finally {
    await server.close();
  }
});

test("request headers merge case-insensitively: enforced Range/Accept-Encoding and the Referer option win", async () => {
  let seen: http.IncomingHttpHeaders = {};
  const server = await listen((req, res) => {
    seen = req.headers;
    res.writeHead(206, { "Content-Range": "bytes 0-9/100", "Content-Length": "10" });
    res.end(Buffer.alloc(10, 1));
  });
  try {
    const res = await fetchRange(`${server.url}/h.bin`, 0, 9, {
      headers: { range: "bytes=0-50", referer: "https://low.test/", "accept-encoding": "gzip", "x-extra": "1" },
      referer: "https://Up.test/",
    });
    assert.equal(res.bytes.length, 10);
    assert.equal(seen["range"], "bytes=0-9");
    assert.equal(seen["referer"], "https://Up.test/");
    // undici appends its own `Accept-Encoding: identity` when a Range header is present
    // (Fetch spec), so the server may see "identity, identity" — but never gzip.
    const encodings = String(seen["accept-encoding"]).split(",").map((s) => s.trim());
    assert.ok(encodings.length >= 1 && encodings.every((e) => e === "identity"), String(seen["accept-encoding"]));
    assert.equal(seen["x-extra"], "1");
  } finally {
    await server.close();
  }
});

test("hostRewritingFetch keeps a Request's method and headers", async () => {
  let seen: { method?: string; referer?: string } = {};
  const server = await listen((req, res) => {
    seen = { method: req.method, referer: req.headers.referer };
    res.writeHead(200);
    res.end();
  });
  try {
    const f = hostRewritingFetch({ "x.test": server.url });
    const res = await f(new Request("https://x.test/p", { method: "HEAD", headers: { Referer: "https://ref.test/" } }));
    assert.equal(res.status, 200);
    assert.equal(seen.method, "HEAD");
    assert.equal(seen.referer, "https://ref.test/");
  } finally {
    await server.close();
  }
});
