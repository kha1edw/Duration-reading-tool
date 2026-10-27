import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { classifyEncryptedValue, decryptCookieValue } from './cookie-crypto.js';

// Build a v10 blob exactly as Chromium would for a given schema version.
function makeV10(key: Buffer, hostKey: string, value: string, schemaVersion: number): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const prefix = schemaVersion >= 24 ? createHash('sha256').update(hostKey).digest() : Buffer.alloc(0);
  const ct = Buffer.concat([cipher.update(Buffer.concat([prefix, Buffer.from(value, 'utf8')])), cipher.final()]);
  return Buffer.concat([Buffer.from('v10'), nonce, ct, cipher.getAuthTag()]);
}

test('classifyEncryptedValue recognises the known markers', () => {
  assert.equal(classifyEncryptedValue(Buffer.alloc(0)), 'empty');
  assert.equal(classifyEncryptedValue(Buffer.from('v10xxxxx')), 'v10');
  assert.equal(classifyEncryptedValue(Buffer.from('v11xxxxx')), 'v11');
  assert.equal(classifyEncryptedValue(Buffer.from('v20xxxxx')), 'v20');
  assert.equal(classifyEncryptedValue(Buffer.from([0x01, 0x00, 0x00, 0x00])), 'legacy-dpapi');
});

test('decryptCookieValue v10 schema 24 strips the 32-byte domain hash prefix', () => {
  const key = randomBytes(32);
  const host = '.example.com';
  const enc = makeV10(key, host, 'the-real-value', 24);
  const result = decryptCookieValue(enc, '', key, { schemaVersion: 24, hostKey: host });
  assert.equal(result.ok, true);
  assert.equal(result.ok && result.value, 'the-real-value');
  assert.equal(result.prefix, 'v10');
});

test('decryptCookieValue v10 schema 20 does not strip a prefix', () => {
  const key = randomBytes(32);
  const enc = makeV10(key, '.example.com', 'short-value', 20);
  const result = decryptCookieValue(enc, '', key, { schemaVersion: 20 });
  assert.equal(result.ok && result.value, 'short-value');
});

test('decryptCookieValue fails cleanly with the wrong key', () => {
  const enc = makeV10(randomBytes(32), '.example.com', 'secret', 24);
  const result = decryptCookieValue(enc, '', randomBytes(32), { schemaVersion: 24 });
  assert.equal(result.ok, false);
  assert.equal(result.prefix, 'v10');
});

test('decryptCookieValue reports v20 as app-bound', () => {
  const enc = Buffer.concat([Buffer.from('v20'), randomBytes(32)]);
  const result = decryptCookieValue(enc, '', randomBytes(32), { schemaVersion: 24 });
  assert.equal(result.ok, false);
  assert.equal(result.prefix, 'v20');
  assert.match(result.ok === false ? result.reason : '', /app-bound/);
});

test('decryptCookieValue reports legacy DPAPI blobs as unsupported', () => {
  const enc = Buffer.from([0x01, 0x00, 0x00, 0x00, 0xd0, 0x8c, 0x9d, 0xdf]);
  const result = decryptCookieValue(enc, '', randomBytes(32), { schemaVersion: 24 });
  assert.equal(result.ok, false);
  assert.equal(result.prefix, 'legacy-dpapi');
});

test('decryptCookieValue falls back to the plaintext column for empty encrypted values', () => {
  const plain = decryptCookieValue(Buffer.alloc(0), 'plain-cookie', randomBytes(32), { schemaVersion: 24 });
  assert.equal(plain.ok && plain.value, 'plain-cookie');
  assert.equal(plain.prefix, 'plain');

  const empty = decryptCookieValue(Buffer.alloc(0), '', randomBytes(32), { schemaVersion: 24 });
  assert.equal(empty.ok && empty.value, '');
  assert.equal(empty.prefix, 'empty');
});

// Encrypt an arbitrary plaintext buffer as a v10 blob (no automatic prefix).
function makeV10Raw(key: Buffer, plaintext: Buffer): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from('v10'), nonce, ct, cipher.getAuthTag()]);
}

test('decryptCookieValue unknown schema strips a 32-byte prefix that holds control bytes', () => {
  const key = randomBytes(32);
  const plaintext = Buffer.concat([Buffer.alloc(32, 0), Buffer.from('heuristic-value')]);
  const enc = makeV10Raw(key, plaintext);
  const result = decryptCookieValue(enc, '', key, { schemaVersion: null });
  assert.equal(result.ok && result.value, 'heuristic-value');
});

test('decryptCookieValue unknown schema leaves a clean ASCII value intact', () => {
  const key = randomBytes(32);
  const value = 'A'.repeat(40);
  const enc = makeV10Raw(key, Buffer.from(value));
  const result = decryptCookieValue(enc, '', key, { schemaVersion: null });
  assert.equal(result.ok && result.value, value);
});
