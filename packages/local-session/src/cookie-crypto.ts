// Decrypt a single Chromium cookie value. Ports the old _decrypt(): AES-256-GCM for
// v10/v11 values, with the modern 32-byte domain-hash prefix handling. App-bound (v20)
// and legacy per-cookie DPAPI values are reported as unreadable rather than guessed at.
import { createDecipheriv } from 'node:crypto';
import { Buffer } from 'node:buffer';

/** The scheme a cookie's encrypted_value uses, inferred from its leading bytes. */
export type ValuePrefix = 'v10' | 'v11' | 'v20' | 'legacy-dpapi' | 'plain' | 'empty';

/** Context needed to strip the modern domain-hash prefix correctly. */
export interface DecryptOptions {
  /** Cookie DB schema version (meta.version), or null when unknown. */
  schemaVersion: number | null;
  /** host_key of the cookie; only used as an optional confirmation of the hash prefix. */
  hostKey?: string;
}

/** Result of attempting to decrypt a cookie value. Never carries a failure's raw bytes. */
export type DecryptResult =
  | { ok: true; value: string; prefix: ValuePrefix }
  | { ok: false; prefix: ValuePrefix; reason: string };

/** Classify an encrypted_value blob by its leading marker bytes. */
export function classifyEncryptedValue(enc: Buffer): ValuePrefix {
  if (enc.length === 0) return 'empty';
  const head = enc.subarray(0, 3).toString('latin1');
  if (head === 'v10') return 'v10';
  if (head === 'v11') return 'v11';
  if (head === 'v20') return 'v20';
  return 'legacy-dpapi';
}

/**
 * Decrypt a cookie's stored value. v10/v11 are AES-256-GCM; empty values fall back to the
 * plaintext column; v20 (app-bound) and legacy DPAPI values return ok:false with a reason.
 */
export function decryptCookieValue(
  enc: Buffer,
  plainValue: string,
  key: Buffer,
  opts: DecryptOptions,
): DecryptResult {
  const prefix = classifyEncryptedValue(enc);

  if (prefix === 'empty') {
    return plainValue.length > 0
      ? { ok: true, value: plainValue, prefix: 'plain' }
      : { ok: true, value: '', prefix: 'empty' };
  }

  if (prefix === 'v10' || prefix === 'v11') {
    if (enc.length < 31) {
      return { ok: false, prefix, reason: 'encrypted value too short for AES-GCM' };
    }
    try {
      const nonce = enc.subarray(3, 15);
      const ciphertext = enc.subarray(15, enc.length - 16);
      const tag = enc.subarray(enc.length - 16);
      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAuthTag(tag);
      const plaintext: Buffer = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      const stripped = stripDomainHashPrefix(plaintext, opts.schemaVersion);
      return { ok: true, value: stripped.toString('utf8'), prefix };
    } catch {
      return { ok: false, prefix, reason: 'decryption failed (wrong key or corrupt value)' };
    }
  }

  if (prefix === 'v20') {
    return { ok: false, prefix, reason: 'app-bound encryption (Chrome 127+); cannot be read outside the browser' };
  }

  return { ok: false, prefix, reason: 'legacy DPAPI-per-cookie value (unsupported)' };
}

// Chromium >= schema 24 prepends a 32-byte SHA-256(host) to the plaintext. When the schema
// is known and >= 24 we always drop it; when unknown we use the old control-byte heuristic.
function stripDomainHashPrefix(plaintext: Buffer, schemaVersion: number | null): Buffer {
  if (schemaVersion !== null) {
    if (schemaVersion >= 24 && plaintext.length >= 32) {
      return plaintext.subarray(32);
    }
    return plaintext;
  }
  // Unknown schema: old heuristic — a control byte in the first 32 bytes implies a hash prefix.
  if (plaintext.length > 32 && hasControlByte(plaintext.subarray(0, 32))) {
    return plaintext.subarray(32);
  }
  return plaintext;
}

// Matches the old tool's test: any byte < 9 or strictly between 13 and 32.
function hasControlByte(first32: Buffer): boolean {
  for (const b of first32) {
    if (b < 9 || (b > 13 && b < 32)) return true;
  }
  return false;
}
