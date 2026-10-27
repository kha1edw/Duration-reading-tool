// Locate Chromium-family browser profiles and cookie stores on disk.
// Ports the old tool's BROWSERS table and the Default-profile lookup in load_cookies().
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asRecord, isDirectory, isFile } from './internal.js';

/** Identifier for a supported Chromium-family browser, in priority order. */
export type BrowserId = 'xvast' | 'chrome' | 'edge' | 'brave';

/** A browser whose User Data directory may hold a borrowable session. */
export interface BrowserCandidate {
  id: BrowserId;
  name: string;
  userDataDir: string;
}

// Priority order matches the old tool: Xvast first, then Chrome, Edge, Brave.
// Segments are joined with path.join so the paths work on Linux test fixtures too.
const BROWSER_DEFS: ReadonlyArray<{ id: BrowserId; name: string; segments: readonly string[] }> = [
  { id: 'xvast', name: 'Xvast', segments: ['Xvast', 'User Data'] },
  { id: 'chrome', name: 'Chrome', segments: ['Google', 'Chrome', 'User Data'] },
  { id: 'edge', name: 'Edge', segments: ['Microsoft', 'Edge', 'User Data'] },
  { id: 'brave', name: 'Brave', segments: ['BraveSoftware', 'Brave-Browser', 'User Data'] },
];

/**
 * Build the Chromium-family browser candidates from %LOCALAPPDATA% (same set as the old BROWSERS list).
 * Returns an empty array when LOCALAPPDATA is not set.
 */
export function candidateBrowsers(env: NodeJS.ProcessEnv = process.env): BrowserCandidate[] {
  const localAppData = env['LOCALAPPDATA'];
  if (typeof localAppData !== 'string' || localAppData.length === 0) return [];
  return BROWSER_DEFS.map((def) => ({
    id: def.id,
    name: def.name,
    userDataDir: join(localAppData, ...def.segments),
  }));
}

/**
 * List the profile directory names inside a User Data dir (Default first, then sorted).
 * Reads Local State -> profile.info_cache; only profiles whose directory exists are returned.
 * Falls back to ['Default'] when Local State cannot be read or yields no existing profile.
 */
export function listProfiles(userDataDir: string): string[] {
  let names: string[] | null = null;
  try {
    const raw = readFileSync(join(userDataDir, 'Local State'), 'utf-8');
    const parsed: unknown = JSON.parse(raw);
    const profile = asRecord(asRecord(parsed)?.['profile'] ?? null);
    const infoCache = asRecord(profile?.['info_cache'] ?? null);
    if (infoCache !== null) names = Object.keys(infoCache);
  } catch {
    names = null;
  }
  if (names === null) return ['Default'];
  const existing = names.filter((n) => isDirectory(join(userDataDir, n)));
  if (existing.length === 0) return ['Default'];
  return orderProfiles(existing);
}

/**
 * Resolve the cookie database path for a profile: <profile>/Network/Cookies,
 * falling back to <profile>/Cookies, or null when neither file exists.
 */
export function cookieDbPath(userDataDir: string, profile: string): string | null {
  const networked = join(userDataDir, profile, 'Network', 'Cookies');
  if (isFile(networked)) return networked;
  const legacy = join(userDataDir, profile, 'Cookies');
  if (isFile(legacy)) return legacy;
  return null;
}

// Order profile names with "Default" first, then the rest in ascending order.
function orderProfiles(names: string[]): string[] {
  const sorted = [...names];
  sorted.sort((a, b) => {
    if (a === b) return 0;
    if (a === 'Default') return -1;
    if (b === 'Default') return 1;
    return a < b ? -1 : 1;
  });
  return sorted;
}
