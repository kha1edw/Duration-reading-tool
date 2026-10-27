import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Buffer } from 'node:buffer';
import type { RawCookieRow } from './cookie-db.js';
import { toSessionCookie } from './cookie-mapping.js';

// End-to-end check that a mapped cookie is accepted by Playwright and sent on requests.
// Skips gracefully when playwright cannot be imported or chromium cannot launch.
test('playwright e2e: a borrowed cookie reaches the server via page.goto and context.request', async (t) => {
  let pw: typeof import('playwright');
  try {
    pw = await import('playwright');
  } catch {
    t.skip('playwright is not available');
    return;
  }

  let browser: Awaited<ReturnType<typeof pw.chromium.launch>>;
  try {
    browser = await pw.chromium.launch();
  } catch (err) {
    t.skip(`chromium could not launch: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  const received: Array<string | undefined> = [];
  const server: Server = createServer((req, res) => {
    received.push(req.headers.cookie);
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}/`;

  try {
    const row: RawCookieRow = {
      hostKey: '127.0.0.1',
      name: 'borrowed',
      encryptedValue: Buffer.alloc(0),
      value: 'yes',
      path: '/',
      expiresUtc: 0n,
      isSecure: false,
      isHttpOnly: false,
      sameSite: 1,
    };
    const cookie = toSessionCookie(row, 'yes', 1_000);
    assert.ok(cookie !== null);

    const context = await browser.newContext();
    await context.addCookies([cookie]);
    const page = await context.newPage();
    await page.goto(url);
    await context.request.get(url);
    await context.close();

    const withCookie = received.filter((c) => c !== undefined && c.includes('borrowed=yes'));
    assert.ok(withCookie.length >= 2, `expected at least 2 requests carrying the cookie, saw ${received.length}`);
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
