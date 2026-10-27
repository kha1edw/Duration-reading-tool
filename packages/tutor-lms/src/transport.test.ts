import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  cappedFetch,
  cookieHeaderSecrets,
  isSameSiteUrl,
  makeRedactor,
  sanitizeCookieHeader,
  sessionCookieSecrets,
} from "./transport.js";

test("sanitizeCookieHeader: joins DevTools-style multi-line input into one header", () => {
  const s = sanitizeCookieHeader("wordpress_logged_in_x=AAA111\r\nwordpress_sec_x=BBB222\r\n");
  assert.equal(s.header, "wordpress_logged_in_x=AAA111; wordpress_sec_x=BBB222");
  assert.equal(s.lines, 2);
  assert.equal(s.removedControlChars, 0);
});

test("sanitizeCookieHeader: strips control characters, normalises separators, handles empty input", () => {
  const nul = sanitizeCookieHeader("a=b\u0000c;d=e ;; ");
  assert.equal(nul.header, "a=bc; d=e");
  assert.equal(nul.removedControlChars, 1);
  assert.equal(nul.lines, 1);

  const empty = sanitizeCookieHeader("  \n \r\n");
  assert.equal(empty.header, "");
  assert.equal(empty.lines, 0);

  const single = sanitizeCookieHeader("  k=v  ");
  assert.equal(single.header, "k=v");
  assert.equal(single.lines, 1);
});

test("cookieHeaderSecrets / sessionCookieSecrets: token-like values and login values only", () => {
  const raw = "wordpress_logged_in_x=TOKEN1234abc; consent=true; n=1; wordpress_sec_x=shortv\nPHPSESSID=0123456789abcdef";
  const secrets = cookieHeaderSecrets(raw);
  assert.ok(secrets.includes(raw.trim()), "whole header");
  assert.ok(secrets.includes("TOKEN1234abc"));
  assert.ok(secrets.includes("0123456789abcdef"));
  assert.ok(secrets.includes("shortv"), "login cookie values are secrets even when short / alphabetic");
  assert.ok(secrets.includes("wordpress_logged_in_x=TOKEN1234abc"));
  assert.equal(secrets.includes("true"), false, "plain words are not redacted");
  assert.equal(secrets.includes("1"), false);

  const fromCookies = sessionCookieSecrets([
    { name: "wordpress_logged_in_abc", value: "user%7C1700000000%7Cabc" },
    { name: "wp-settings-1", value: "mfold%3Do" },
    { name: "flag", value: "yes" },
  ]);
  assert.ok(fromCookies.includes("user%7C1700000000%7Cabc"));
  assert.ok(fromCookies.includes("mfold%3Do"));
  assert.equal(fromCookies.includes("yes"), false);
});

test("makeRedactor: replaces every secret (longest first) and sees later additions", () => {
  const secrets: string[] = ["abcdef12345", "abcdef"];
  const redact = makeRedactor(secrets);
  assert.equal(redact('Headers.append: "k=abcdef12345" is invalid; abcdef'), 'Headers.append: "k=[redacted]" is invalid; [redacted]');
  assert.equal(redact("nothing here"), "nothing here");
  secrets.push("zzz-later-999");
  assert.equal(redact("x zzz-later-999 y"), "x [redacted] y");
});

test("isSameSiteUrl: suffix matching for DNS names, exact matching for IP literals", () => {
  assert.equal(isSameSiteUrl("https://students.example.com/courses/x/", "www.example.com", "example.com"), true);
  assert.equal(isSameSiteUrl("https://example.com/", "www.example.com", "example.com"), true);
  assert.equal(isSameSiteUrl("https://notexample.com/", "www.example.com", "example.com"), false);
  assert.equal(isSameSiteUrl("https://evil.com/example.com", "www.example.com", "example.com"), false);
  assert.equal(isSameSiteUrl("not a url", "www.example.com", "example.com"), false);
  // IP literals: '1.10' is a meaningless suffix; only the same address matches.
  assert.equal(isSameSiteUrl("http://192.168.1.10/courses/x/lesson/y/", "192.168.1.10", "1.10"), true);
  assert.equal(isSameSiteUrl("http://10.0.1.10/courses/x/lesson/y/", "192.168.1.10", "1.10"), false);
  assert.equal(isSameSiteUrl("http://127.0.0.1:8080/x", "127.0.0.1", "0.1"), true);
});

interface TestServer {
  url: string;
  close(): Promise<void>;
}

/** A tiny server: /small (with Content-Length), /big-cl (1 MiB, Content-Length), /big-chunked (1 MiB, chunked). */
async function startServer(): Promise<TestServer> {
  const big = Buffer.alloc(1024 * 1024, 0x61);
  const server = http.createServer((req, res) => {
    if (req.url === "/small") {
      res.writeHead(200, { "Content-Type": "text/html", "Content-Length": "5" });
      res.end("hello");
    } else if (req.url === "/big-cl") {
      res.writeHead(200, { "Content-Type": "text/html", "Content-Length": String(big.length) });
      res.end(big);
    } else if (req.url === "/big-chunked") {
      res.writeHead(200, { "Content-Type": "text/html" });
      let sent = 0;
      const pump = (): void => {
        while (sent < big.length) {
          const chunk = big.subarray(sent, sent + 16384);
          sent += chunk.length;
          if (!res.write(chunk)) {
            res.once("drain", pump);
            return;
          }
        }
        res.end();
      };
      pump();
    } else if (req.url === "/empty") {
      res.writeHead(204);
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

test("cappedFetch: small bodies pass through, oversized bodies fail (declared or streamed)", async () => {
  const server = await startServer();
  try {
    const f = cappedFetch(fetch, 64 * 1024);
    const small = await f(`${server.url}/small`);
    assert.equal(small.status, 200);
    assert.equal(small.headers.get("content-type"), "text/html");
    assert.equal(await small.text(), "hello");

    // Content-Length over the cap: rejected before any body byte is read.
    await assert.rejects(f(`${server.url}/big-cl`), /exceeds 65536 bytes \(Content-Length 1048576\)/);

    // Chunked body over the cap: fails while streaming instead of buffering 1 MiB.
    const chunked = await f(`${server.url}/big-chunked`);
    assert.equal(chunked.status, 200);
    await assert.rejects(chunked.text(), /exceeds 65536 bytes/);

    // A null-body status is returned untouched.
    const empty = await f(`${server.url}/empty`);
    assert.equal(empty.status, 204);
  } finally {
    await server.close();
  }
});
