import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidateBrowsers, cookieDbPath, listProfiles } from './chromium-paths.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'cp-test-'));
}

test('candidateBrowsers builds the 4 browsers from LOCALAPPDATA in priority order', () => {
  const browsers = candidateBrowsers({ LOCALAPPDATA: '/fake/local' } as NodeJS.ProcessEnv);
  assert.deepEqual(
    browsers.map((b) => b.id),
    ['xvast', 'chrome', 'edge', 'brave'],
  );
  assert.equal(browsers[0]?.userDataDir, join('/fake/local', 'Xvast', 'User Data'));
  assert.equal(browsers[1]?.userDataDir, join('/fake/local', 'Google', 'Chrome', 'User Data'));
  assert.equal(browsers[2]?.userDataDir, join('/fake/local', 'Microsoft', 'Edge', 'User Data'));
  assert.equal(browsers[3]?.userDataDir, join('/fake/local', 'BraveSoftware', 'Brave-Browser', 'User Data'));
});

test('candidateBrowsers returns [] when LOCALAPPDATA is missing', () => {
  assert.deepEqual(candidateBrowsers({} as NodeJS.ProcessEnv), []);
});

test('listProfiles returns Default first then sorted, excluding non-existent dirs', () => {
  const dir = tmp();
  try {
    for (const p of ['Default', 'Profile 1', 'Profile 2']) mkdirSync(join(dir, p));
    // "Profile 3" is in info_cache but has no directory -> excluded.
    const localState = {
      profile: { info_cache: { 'Profile 2': {}, Default: {}, 'Profile 1': {}, 'Profile 3': {} } },
    };
    writeFileSync(join(dir, 'Local State'), JSON.stringify(localState));
    assert.deepEqual(listProfiles(dir), ['Default', 'Profile 1', 'Profile 2']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('listProfiles falls back to [Default] when Local State is unreadable', () => {
  const dir = tmp();
  try {
    assert.deepEqual(listProfiles(dir), ['Default']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cookieDbPath prefers Network/Cookies, then Cookies, else null', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, 'Default', 'Network'), { recursive: true });
    assert.equal(cookieDbPath(dir, 'Default'), null);

    writeFileSync(join(dir, 'Default', 'Cookies'), 'x');
    assert.equal(cookieDbPath(dir, 'Default'), join(dir, 'Default', 'Cookies'));

    writeFileSync(join(dir, 'Default', 'Network', 'Cookies'), 'x');
    assert.equal(cookieDbPath(dir, 'Default'), join(dir, 'Default', 'Network', 'Cookies'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
