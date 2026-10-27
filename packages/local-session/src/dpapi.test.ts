import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import type { execFile } from 'node:child_process';
import { buildUnprotectScript, dpapiUnprotect, encodePowerShellCommand } from './dpapi.js';

interface SpawnCapture {
  file?: string;
  args?: readonly string[];
}

// Build a fake execFile that invokes the callback with the given stdout/stderr/error.
function fakeSpawn(
  capture: SpawnCapture,
  stdout: string,
  stderr = '',
  error: Error | null = null,
): typeof execFile {
  const impl = (
    file: string,
    args: readonly string[] | undefined | null,
    _options: unknown,
    callback?: unknown,
  ): unknown => {
    capture.file = file;
    capture.args = args ?? [];
    if (typeof callback === 'function') {
      (callback as (e: Error | null, so: string, se: string) => void)(error, stdout, stderr);
    }
    return {};
  };
  return impl as unknown as typeof execFile;
}

test('encodePowerShellCommand round-trips UTF-16LE base64', () => {
  const script = buildUnprotectScript('QUJD');
  const encoded = encodePowerShellCommand(script);
  assert.equal(Buffer.from(encoded, 'base64').toString('utf16le'), script);
});

test('buildUnprotectScript embeds the base64 and the CurrentUser scope', () => {
  const script = buildUnprotectScript('QUJD');
  assert.match(script, /Add-Type -AssemblyName System\.Security/);
  assert.match(script, /FromBase64String\('QUJD'\)/);
  assert.match(script, /DataProtectionScope\]::CurrentUser/);
});

test('dpapiUnprotect decodes base64 stdout from the injected spawn', async () => {
  const key = randomBytes(32);
  const capture: SpawnCapture = {};
  const spawn = fakeSpawn(capture, key.toString('base64'));
  const out = await dpapiUnprotect(Buffer.from('ignored'), { spawnImpl: spawn });
  assert.deepEqual(out, key);
  // The command carries -EncodedCommand whose payload decodes back to the script.
  assert.ok(capture.args?.includes('-EncodedCommand'));
  const idx = capture.args?.indexOf('-EncodedCommand') ?? -1;
  const encoded = capture.args?.[idx + 1] ?? '';
  assert.match(Buffer.from(encoded, 'base64').toString('utf16le'), /ProtectedData\]::Unprotect/);
});

test('dpapiUnprotect rejects with a stderr snippet on failure', async () => {
  const capture: SpawnCapture = {};
  const spawn = fakeSpawn(capture, '', 'Key not valid for use in specified state.', new Error('exit 1'));
  await assert.rejects(dpapiUnprotect(Buffer.from('x'), { spawnImpl: spawn }), /Key not valid/);
});

test('dpapiUnprotect throws off Windows when no spawnImpl is injected', async () => {
  if (process.platform === 'win32') return; // this assertion only holds off Windows
  await assert.rejects(dpapiUnprotect(Buffer.from('x')), /only available on Windows/);
});

test('buildUnprotectScript accepts only standard base64', () => {
  // Anything outside the base64 alphabet (quotes, newlines, URL-safe variants) is rejected
  // because the value is embedded in a quoted PowerShell literal.
  assert.throws(() => buildUnprotectScript("QUJD'x"), /base64/);
  assert.throws(() => buildUnprotectScript('QUJD\n'), /base64/);
  assert.throws(() => buildUnprotectScript('QU-D'), /base64/);
  assert.doesNotThrow(() => buildUnprotectScript(''));
  assert.doesNotThrow(() => buildUnprotectScript(randomBytes(40).toString('base64')));
});
