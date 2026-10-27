import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { readEncryptedKey } from './local-state.js';

function withLocalState(localState: unknown, fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'ls-test-'));
  try {
    writeFileSync(join(dir, 'Local State'), JSON.stringify(localState));
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('readEncryptedKey detects a DPAPI key and strips the 5-byte prefix', () => {
  const protectedKey = Buffer.from('0123456789abcdef0123456789abcdef');
  const encoded = Buffer.concat([Buffer.from('DPAPI'), protectedKey]).toString('base64');
  withLocalState({ os_crypt: { encrypted_key: encoded } }, (dir) => {
    const info = readEncryptedKey(dir);
    assert.equal(info.kind, 'dpapi');
    assert.equal(info.hasAppBoundKey, false);
    assert.deepEqual(info.protectedKey, protectedKey);
    assert.equal(info.raw.length, 5 + protectedKey.length);
  });
});

test('readEncryptedKey reports app_bound_encrypted_key presence alongside a DPAPI key', () => {
  const encoded = Buffer.concat([Buffer.from('DPAPI'), Buffer.alloc(32, 7)]).toString('base64');
  const appBound = Buffer.from('APPBdummy').toString('base64');
  withLocalState({ os_crypt: { encrypted_key: encoded, app_bound_encrypted_key: appBound } }, (dir) => {
    const info = readEncryptedKey(dir);
    assert.equal(info.kind, 'dpapi');
    assert.equal(info.hasAppBoundKey, true);
  });
});

test('readEncryptedKey returns kind app-bound when only an app-bound key is present', () => {
  const appBound = Buffer.from('APPBdummy').toString('base64');
  withLocalState({ os_crypt: { app_bound_encrypted_key: appBound } }, (dir) => {
    const info = readEncryptedKey(dir);
    assert.equal(info.kind, 'app-bound');
    assert.equal(info.hasAppBoundKey, true);
    assert.equal(info.protectedKey.length, 0);
  });
});

test('readEncryptedKey classifies a non-DPAPI key as unknown', () => {
  const encoded = Buffer.from('not-a-dpapi-blob').toString('base64');
  withLocalState({ os_crypt: { encrypted_key: encoded } }, (dir) => {
    assert.equal(readEncryptedKey(dir).kind, 'unknown');
  });
});

test('readEncryptedKey throws when there is no key material at all', () => {
  withLocalState({ os_crypt: {} }, (dir) => {
    assert.throws(() => readEncryptedKey(dir));
  });
});
