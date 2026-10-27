// Unprotect a Windows DPAPI blob by shelling out to PowerShell's ProtectedData API.
// Replaces the old _dpapi() ctypes call with a PowerShell bridge so the master key
// can be recovered without native bindings. Injectable for tests on non-Windows hosts.
import { Buffer } from 'node:buffer';
import type { execFile } from 'node:child_process';

/** Options for dpapiUnprotect; spawnImpl is injectable so tests can run off Windows. */
export interface DpapiOptions {
  powershellPath?: string;
  timeoutMs?: number;
  spawnImpl?: typeof execFile;
}

// Standard base64 alphabet only (what Buffer#toString('base64') emits).
const STANDARD_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Build the PowerShell script that DPAPI-unprotects a base64 blob and prints the
 * recovered bytes as base64 (CurrentUser scope, matching the browser's own scope).
 * Throws unless the input is standard base64, since it is embedded in a quoted literal.
 */
export function buildUnprotectScript(protectedB64: string): string {
  if (!STANDARD_BASE64_RE.test(protectedB64)) {
    throw new Error('buildUnprotectScript expects a standard base64 string');
  }
  return [
    'Add-Type -AssemblyName System.Security',
    `[Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String('${protectedB64}'), $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser))`,
  ].join('\n');
}

/** Encode a PowerShell script as base64 of its UTF-16LE bytes, for powershell -EncodedCommand. */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * DPAPI-unprotect a blob via powershell.exe -EncodedCommand and return the recovered bytes.
 * Throws with a stderr snippet on failure, and throws when run off Windows with no spawnImpl.
 */
export async function dpapiUnprotect(data: Buffer, opts: DpapiOptions = {}): Promise<Buffer> {
  const spawnImpl = opts.spawnImpl;
  if (process.platform !== 'win32' && spawnImpl === undefined) {
    throw new Error('DPAPI is only available on Windows');
  }
  const impl = spawnImpl ?? (await import('node:child_process')).execFile;
  const psPath = opts.powershellPath ?? 'powershell.exe';
  const timeout = opts.timeoutMs ?? 20000;
  const script = buildUnprotectScript(data.toString('base64'));
  const encoded = encodePowerShellCommand(script);
  const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded];

  const stdout = await new Promise<string>((resolve, reject) => {
    impl(
      psPath,
      args,
      { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error, out, err) => {
        if (error) {
          const snippet = toText(err).trim().slice(0, 200);
          reject(new Error(`DPAPI unprotect failed${snippet.length > 0 ? `: ${snippet}` : `: ${error.message}`}`));
          return;
        }
        resolve(toText(out));
      },
    );
  });

  const trimmed = stdout.trim();
  const recovered = Buffer.from(trimmed, 'base64');
  if (recovered.length === 0 && trimmed.length > 0) {
    throw new Error('DPAPI unprotect produced no output');
  }
  return recovered;
}

// Normalise execFile stdout/stderr (string with an encoding, Buffer without) to a string.
function toText(value: string | Buffer): string {
  return typeof value === 'string' ? value : value.toString('utf8');
}
