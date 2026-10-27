import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { probeCdp } from './cdp.js';

function startServer(handler: (path: string) => { status: number; body: string }): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const { status, body } = handler(req.url ?? '');
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

test('probeCdp parses /json/version fields', async () => {
  const srv = await startServer((path) => {
    if (path === '/json/version') {
      return {
        status: 200,
        body: JSON.stringify({
          Browser: 'Chrome/120.0.0.0',
          'Protocol-Version': '1.3',
          webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/abc',
        }),
      };
    }
    return { status: 404, body: '{}' };
  });
  try {
    const probe = await probeCdp(srv.url);
    assert.equal(probe.ok, true);
    assert.equal(probe.browser, 'Chrome/120.0.0.0');
    assert.equal(probe.protocolVersion, '1.3');
    assert.equal(probe.webSocketDebuggerUrl, 'ws://127.0.0.1:9222/devtools/browser/abc');
  } finally {
    await srv.close();
  }
});

test('probeCdp returns ok:false with an error when the endpoint is unreachable', async () => {
  const probe = await probeCdp('http://127.0.0.1:1', { timeoutMs: 500 });
  assert.equal(probe.ok, false);
  assert.ok(probe.error !== undefined);
});
