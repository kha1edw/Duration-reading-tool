import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { hlsDurationSeconds, parseM3u8, resolveManifestUrl, sumExtinf } from "./hls.js";
import { startRangeServer } from "./test-utils/range-server.js";

const MASTER = [
  "#EXTM3U",
  "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360",
  "media.m3u8?token=T",
  "",
].join("\n");

const MEDIA = [
  "#EXTM3U",
  "#EXT-X-TARGETDURATION:2",
  "#EXT-X-PLAYLIST-TYPE:VOD",
  "#EXTINF:2.0,",
  "seg0.ts",
  "#EXTINF:2.0,",
  "seg1.ts",
  "#EXTINF:2.0,",
  "seg2.ts",
  "#EXTINF:1.4,",
  "seg3.ts",
  "#EXT-X-ENDLIST",
  "",
].join("\n");

test("parseM3u8 classifies master", () => {
  const p = parseM3u8(MASTER);
  assert.equal(p.kind, "master");
  assert.equal(p.variants.length, 1);
  assert.deepEqual(p.variants[0], { uri: "media.m3u8?token=T", bandwidth: 800000, resolution: "640x360" });
});

test("parseM3u8 classifies media and sums EXTINF", () => {
  const p = parseM3u8(MEDIA);
  assert.equal(p.kind, "media");
  assert.deepEqual(p.segmentDurations, [2, 2, 2, 1.4]);
  assert.ok(Math.abs(p.totalSeconds - 7.4) < 1e-9);
  assert.equal(p.endList, true);
});

test("parseM3u8 classifies unknown", () => {
  const p = parseM3u8("#EXTM3U\n#EXT-X-VERSION:3\n");
  assert.equal(p.kind, "unknown");
  assert.equal(p.variants.length, 0);
  assert.equal(p.segmentDurations.length, 0);
});

test("sumExtinf", () => {
  assert.ok(Math.abs(sumExtinf(MEDIA) - 7.4) < 1e-9);
  assert.equal(sumExtinf(MASTER), 0);
});

test("resolveManifestUrl resolves relative paths and keeps the query string", () => {
  assert.equal(
    resolveManifestUrl("720p/video.m3u8", "https://h.example/g/playlist.m3u8"),
    "https://h.example/g/720p/video.m3u8",
  );
  assert.equal(
    resolveManifestUrl("video.m3u8?token=abc&expires=9", "https://h.example/g/playlist.m3u8?x=1"),
    "https://h.example/g/video.m3u8?token=abc&expires=9",
  );
});

test("hlsDurationSeconds: master → media, floats summed, query preserved on the hop", async () => {
  const server = await startRangeServer(
    {
      "/g/playlist.m3u8": MASTER,
      "/g/media.m3u8": MEDIA,
    },
    "range",
  );
  try {
    const res = await hlsDurationSeconds(`${server.url}/g/playlist.m3u8`);
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-9);
    assert.equal(res.segments, 4);
    assert.equal(res.masterUrl, `${server.url}/g/playlist.m3u8`);
    assert.equal(res.mediaUrl, `${server.url}/g/media.m3u8?token=T`);
    // the variant hop must have carried the query string
    assert.ok(server.requests.some((r) => r.url === "/g/media.m3u8?token=T"));
  } finally {
    await server.close();
  }
});

test("hlsDurationSeconds: a direct media playlist sums immediately", async () => {
  const server = await startRangeServer({ "/only/media.m3u8": MEDIA }, "range");
  try {
    const res = await hlsDurationSeconds(`${server.url}/only/media.m3u8`);
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-9);
    assert.equal(res.segments, 4);
    assert.equal(res.masterUrl, undefined);
  } finally {
    await server.close();
  }
});

test("hlsDurationSeconds: empty media playlist throws", async () => {
  const empty = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-ENDLIST\n";
  const server = await startRangeServer({ "/e.m3u8": empty }, "range");
  try {
    await assert.rejects(hlsDurationSeconds(`${server.url}/e.m3u8`), /empty HLS media playlist/);
  } finally {
    await server.close();
  }
});

test("hlsDurationSeconds: a variant that is itself a master throws", async () => {
  const server = await startRangeServer(
    {
      "/g/playlist.m3u8": MASTER,
      "/g/media.m3u8": MASTER, // variant resolves to another master
    },
    "range",
  );
  try {
    await assert.rejects(hlsDurationSeconds(`${server.url}/g/playlist.m3u8`), /itself a master/);
  } finally {
    await server.close();
  }
});

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("hlsDurationSeconds matches ffprobe on an ffmpeg-generated VOD playlist", async (t) => {
  if (!hasFfmpeg()) {
    t.skip("ffmpeg/ffprobe not available");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vprobe-hls-"));
  const m3u8 = path.join(dir, "out.m3u8");
  try {
    execFileSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=7.4:size=128x96:rate=10",
        "-pix_fmt",
        "yuv420p",
        "-f",
        "hls",
        "-hls_time",
        "2",
        "-hls_list_size",
        "0",
        "-hls_playlist_type",
        "vod",
        "-y",
        m3u8,
      ],
      { stdio: "ignore" },
    );
    const expected = Number(
      execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", m3u8], {
        encoding: "utf8",
      }).trim(),
    );
    const text = fs.readFileSync(m3u8, "utf8");
    const server = await startRangeServer({ "/out.m3u8": text }, "range");
    try {
      const res = await hlsDurationSeconds(`${server.url}/out.m3u8`);
      assert.ok(Math.abs(res.seconds - expected) < 0.5, `probe=${res.seconds} ffprobe=${expected}`);
    } finally {
      await server.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseM3u8 / sumExtinf skip a malformed #EXTINF instead of producing NaN", () => {
  const text = "#EXTM3U\n#EXTINF:.,\nseg.ts\n#EXTINF:2.0,\nseg2.ts\n#EXTINF:.5,\nseg3.ts\n#EXTINF: 1.25,title\nseg4.ts\n";
  const p = parseM3u8(text);
  assert.equal(p.kind, "media");
  assert.deepEqual(p.segmentDurations, [2, 0.5, 1.25]);
  assert.ok(Number.isFinite(p.totalSeconds));
  assert.ok(Math.abs(p.totalSeconds - 3.75) < 1e-9);
  assert.ok(Math.abs(sumExtinf(text) - 3.75) < 1e-9);
});
