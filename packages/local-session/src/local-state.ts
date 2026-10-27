// Read the OS-encrypted master key material from a browser's Local State file.
// Ports the key-reading half of the old _aes_key(): base64-decode os_crypt.encrypted_key
// and strip the 5-byte "DPAPI" prefix.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { asRecord, stringField } from './internal.js';

/** What kind of os_crypt key the Local State advertises. */
export type KeyKind = 'dpapi' | 'app-bound' | 'unknown';

/** The encrypted key material plus metadata needed to decide how to unprotect it. */
export interface EncryptedKeyInfo {
  kind: KeyKind;
  /** DPAPI blob with the 5-byte "DPAPI" prefix removed (empty for non-DPAPI kinds). */
  protectedKey: Buffer;
  /** The raw base64-decoded encrypted_key bytes (with any prefix). */
  raw: Buffer;
  /** Whether os_crypt.app_bound_encrypted_key is present (Chrome 127+). */
  hasAppBoundKey: boolean;
}

/**
 * Read and classify os_crypt.encrypted_key from <userDataDir>/Local State.
 * Throws when the file is missing/invalid or holds no usable key material.
 */
export function readEncryptedKey(userDataDir: string): EncryptedKeyInfo {
  const raw = readFileSync(join(userDataDir, 'Local State'), 'utf-8');
  const parsed: unknown = JSON.parse(raw);
  const osCrypt = asRecord(asRecord(parsed)?.['os_crypt'] ?? null);
  const encB64 = stringField(osCrypt, 'encrypted_key');
  const appBound = stringField(osCrypt, 'app_bound_encrypted_key');
  const hasAppBoundKey = typeof appBound === 'string' && appBound.length > 0;

  if (encB64 === undefined || encB64.length === 0) {
    if (hasAppBoundKey) {
      return { kind: 'app-bound', protectedKey: Buffer.alloc(0), raw: Buffer.alloc(0), hasAppBoundKey: true };
    }
    throw new Error('os_crypt.encrypted_key not found in Local State');
  }

  const rawKey = Buffer.from(encB64, 'base64');
  if (rawKey.subarray(0, 5).toString('latin1') === 'DPAPI') {
    return { kind: 'dpapi', protectedKey: rawKey.subarray(5), raw: rawKey, hasAppBoundKey };
  }
  return { kind: 'unknown', protectedKey: rawKey, raw: rawKey, hasAppBoundKey };
}
