import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  findMvhdCandidates,
  isPlausibleMvhd,
  mp4DurationFromBuffer,
  mp4DurationSeconds,
  parseMvhd,
  readBoxHeader,
} from "./mp4.js";
import { buildSyntheticMp4 } from "./synthetic-mp4.js";
import { startRangeServer, type RangeMode } from "./test-utils/range-server.js";

function mvhdAt(buf: Buffer): number {
  return buf.indexOf(Buffer.from("mvhd", "latin1"));
}

test("parseMvhd + isPlausibleMvhd: synthetic v0", () => {
  const buf = buildSyntheticMp4({ seconds: 7.4, timescale: 1000, version: 0 });
  const i = mvhdAt(buf);
  const info = parseMvhd(buf, i);
  assert.ok(info);
  assert.equal(info.version, 0);
  assert.equal(info.timescale, 1000);
  assert.equal(info.duration, 7400);
  assert.ok(Math.abs(info.seconds - 7.4) < 1e-9);
  assert.equal(info.boxSize, 108);
  assert.equal(isPlausibleMvhd(buf, i), true);
});

test("parseMvhd + isPlausibleMvhd: synthetic v1 with duration > 2^32 ticks", () => {
  const buf = buildSyntheticMp4({ seconds: 100, timescale: 100_000_000, version: 1 });
  const i = mvhdAt(buf);
  const info = parseMvhd(buf, i);
  assert.ok(info);
  assert.equal(info.version, 1);
  assert.equal(info.timescale, 100_000_000);
  assert.equal(info.duration, 10_000_000_000);
  assert.ok(info.duration > 2 ** 32);
  assert.ok(Math.abs(info.seconds - 100) < 1e-9);
  assert.equal(info.boxSize, 120);
  assert.equal(isPlausibleMvhd(buf, i), true);
});

test("isPlausibleMvhd rejects a false candidate in a garbage buffer", () => {
  const buf = Buffer.alloc(200, 0xff);
  buf.write("mvhd", 50, "latin1");
  assert.equal(isPlausibleMvhd(buf, 50), false);
  assert.equal(findMvhdCandidates(buf).length, 0);
  assert.equal(mp4DurationFromBuffer(buf), null);
});

test("isPlausibleMvhd rejects a real-looking mvhd with non-zero flags", () => {
  const buf = buildSyntheticMp4({ seconds: 10, version: 0 });
  const i = mvhdAt(buf);
  assert.equal(isPlausibleMvhd(buf, i), true);
  // Corrupt a flags byte (i+5..i+7 must all be zero).
  const corrupt = Buffer.from(buf);
  corrupt.writeUInt8(0x01, i + 6);
  assert.equal(isPlausibleMvhd(corrupt, i), false);
});

test("mp4DurationFromBuffer finds the mvhd anywhere", () => {
  const buf = buildSyntheticMp4({ seconds: 12.5, moovPosition: "end" });
  const info = mp4DurationFromBuffer(buf);
  assert.ok(info);
  assert.ok(Math.abs(info.seconds - 12.5) < 1e-9);
});

test("readBoxHeader: 32-bit, 64-bit (size==1), to-EOF (size==0), uuid", () => {
  // normal 32-bit
  const normal = Buffer.alloc(8);
  normal.writeUInt32BE(116, 0);
  normal.write("moov", 4, "latin1");
  const n = readBoxHeader(normal, 0);
  assert.deepEqual(n, { offset: 0, type: "moov", size: 116, headerSize: 8, next: 116 });

  // 64-bit largesize
  const large = Buffer.alloc(16);
  large.writeUInt32BE(1, 0);
  large.write("mdat", 4, "latin1");
  large.writeBigUInt64BE(200n, 8);
  const l = readBoxHeader(large, 0);
  assert.deepEqual(l, { offset: 0, type: "mdat", size: 200, headerSize: 16, next: 200 });

  // size==0 → to EOF
  const eof = Buffer.alloc(8);
  eof.writeUInt32BE(0, 0);
  eof.write("mdat", 4, "latin1");
  const e = readBoxHeader(eof, 0);
  assert.deepEqual(e, { offset: 0, type: "mdat", size: null, headerSize: 8, next: null });

  // uuid → headerSize += 16
  const uuid = Buffer.alloc(24);
  uuid.writeUInt32BE(24, 0);
  uuid.write("uuid", 4, "latin1");
  const u = readBoxHeader(uuid, 0);
  assert.deepEqual(u, { offset: 0, type: "uuid", size: 24, headerSize: 24, next: 24 });

  // malformed: size smaller than header → null
  const bad = Buffer.alloc(8);
  bad.writeUInt32BE(4, 0);
  bad.write("free", 4, "latin1");
  assert.equal(readBoxHeader(bad, 0), null);

  // fewer than 8 bytes → null
  assert.equal(readBoxHeader(Buffer.alloc(4), 0), null);
});

test("readBoxHeader: absoluteBase offsets the reported positions", () => {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(100, 0);
  b.write("moov", 4, "latin1");
  const h = readBoxHeader(b, 0, 1000);
  assert.equal(h?.offset, 1000);
  assert.equal(h?.next, 1100);
});

interface ProbeCase {
  name: string;
  build: () => Buffer;
  mode: RangeMode;
  headBytes?: number;
  expectVia: string;
  expectSeconds: number;
  singleRequest?: boolean;
  expectHead?: boolean;
}

const cases: ProbeCase[] = [
  {
    name: "moov at start → via head, single request",
    build: () => buildSyntheticMp4({ seconds: 7.4, moovPosition: "start" }),
    mode: "range",
    expectVia: "head",
    expectSeconds: 7.4,
    singleRequest: true,
  },
  {
    name: "moov at end → via after-mdat",
    build: () => buildSyntheticMp4({ seconds: 9.2, moovPosition: "end", mdatBytes: 2000 }),
    mode: "range",
    headBytes: 512,
    expectVia: "after-mdat",
    expectSeconds: 9.2,
  },
  {
    name: "moov at end with mdat size==0 → via tail",
    build: () => buildSyntheticMp4({ seconds: 5.5, moovPosition: "end", mdatToEof: true, mdatBytes: 2000 }),
    mode: "range",
    headBytes: 512,
    expectVia: "tail-1mib",
    expectSeconds: 5.5,
  },
  {
    name: "DRM4XVAST random prefix before ftyp",
    build: () => {
      const prefix = Buffer.alloc(128, 0x5a);
      prefix.write("DRM4XVAST", 50, "latin1");
      return buildSyntheticMp4({ seconds: 8.0, moovPosition: "start", prefix });
    },
    mode: "range",
    expectVia: "head",
    expectSeconds: 8.0,
  },
  {
    name: "free box before moov",
    build: () => buildSyntheticMp4({ seconds: 6.3, moovPosition: "start", freeBox: true }),
    mode: "range",
    expectVia: "head",
    expectSeconds: 6.3,
  },
  {
    name: "large mdat (64-bit) with moov at end → via after-mdat",
    build: () => buildSyntheticMp4({ seconds: 4.1, moovPosition: "end", largeMdat: true, mdatBytes: 2000 }),
    mode: "range",
    headBytes: 512,
    expectVia: "after-mdat",
    expectSeconds: 4.1,
  },
  {
    name: "ignore-range mode (server returns 200)",
    build: () => buildSyntheticMp4({ seconds: 3.3, moovPosition: "start" }),
    mode: "ignore-range",
    expectVia: "head",
    expectSeconds: 3.3,
  },
  {
    name: "no-content-range mode (falls back to HEAD for total)",
    build: () => buildSyntheticMp4({ seconds: 11.0, moovPosition: "start" }),
    mode: "no-content-range",
    expectVia: "head",
    expectSeconds: 11.0,
    expectHead: true,
  },
];

for (const c of cases) {
  test(`mp4DurationSeconds: ${c.name}`, async () => {
    const buf = c.build();
    const server = await startRangeServer({ "/v.mp4": buf }, c.mode);
    try {
      const opts = c.headBytes !== undefined ? { headBytes: c.headBytes } : {};
      const res = await mp4DurationSeconds(`${server.url}/v.mp4`, opts);
      assert.equal(res.via, c.expectVia, `via for ${c.name}`);
      assert.ok(Math.abs(res.seconds - c.expectSeconds) < 1e-6, `seconds for ${c.name}: ${res.seconds}`);
      assert.ok(res.bytesRead > 0);
      assert.ok(res.bytesRead <= 16 * 1024 * 1024);
      if (c.singleRequest) {
        assert.equal(server.requests.length, 1, "moov-start should read only the head");
        assert.ok(res.bytesRead <= buf.length);
      }
      if (c.expectHead) {
        assert.ok(
          server.requests.some((r) => r.method.toUpperCase() === "HEAD"),
          "expected a HEAD request for total size",
        );
      }
    } finally {
      await server.close();
    }
  });
}

test("mp4DurationSeconds: gzip-labelled range is rejected", async () => {
  const buf = buildSyntheticMp4({ seconds: 5, moovPosition: "start" });
  const server = await startRangeServer({ "/v.mp4": buf }, "gzip-label");
  try {
    await assert.rejects(
      mp4DurationSeconds(`${server.url}/v.mp4`, { retries: 1 }),
      /content-encoding/i,
    );
  } finally {
    await server.close();
  }
});

// ---- ffmpeg-backed real-file fixtures (skipped gracefully if ffmpeg is missing) ----

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function ffprobeSeconds(file: string): number {
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file],
    { encoding: "utf8" },
  );
  return Number(out.trim());
}

for (const faststart of [true, false]) {
  test(`mp4DurationSeconds matches ffprobe (faststart=${faststart})`, async (t) => {
    if (!hasFfmpeg()) {
      t.skip("ffmpeg/ffprobe not available");
      return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vprobe-mp4-"));
    const file = path.join(dir, "out.mp4");
    try {
      const args = [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=7.4:size=128x96:rate=10",
        "-pix_fmt",
        "yuv420p",
      ];
      if (faststart) args.push("-movflags", "+faststart");
      args.push("-y", file);
      execFileSync("ffmpeg", args, { stdio: "ignore" });

      const expected = ffprobeSeconds(file);
      const buf = fs.readFileSync(file);
      const server = await startRangeServer({ "/real.mp4": buf }, "range");
      try {
        const res = await mp4DurationSeconds(`${server.url}/real.mp4`);
        assert.ok(
          Math.abs(res.seconds - expected) < 0.01,
          `probe=${res.seconds} ffprobe=${expected} via=${res.via}`,
        );
      } finally {
        await server.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// ---- budget / ignore-range / no-ftyp regressions ----

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
}

/** Split a synthetic moov-start MP4 into its ftyp, mvhd box and mdat parts. */
function parts(seconds: number, mdatBytes: number): { ftyp: Buffer; mvhdBox: Buffer; mdat: Buffer } {
  const buf = buildSyntheticMp4({ seconds, moovPosition: "start", mdatBytes });
  const ftyp = buf.subarray(0, buf.readUInt32BE(0));
  const moovStart = ftyp.length;
  const moovSize = buf.readUInt32BE(moovStart);
  return { ftyp, mvhdBox: buf.subarray(moovStart + 8, moovStart + moovSize), mdat: buf.subarray(moovStart + moovSize) };
}

function freeBox(size: number): Buffer {
  const pad = Buffer.alloc(size, 0);
  pad.writeUInt32BE(size, 0);
  pad.write("free", 4, "latin1");
  return pad;
}

/** A moov box holding the mvhd with optional 'free' pads before and after it. */
function paddedMoov(mvhdBox: Buffer, padBefore: number, padAfter: number): Buffer {
  const children: Buffer[] = [];
  if (padBefore > 0) children.push(freeBox(padBefore));
  children.push(mvhdBox);
  if (padAfter > 0) children.push(freeBox(padAfter));
  const payload = Buffer.concat(children);
  return Buffer.concat([u32(8 + payload.length), Buffer.from("moov", "latin1"), payload]);
}

test("mp4DurationSeconds: ignore-range server with moov at end → after-mdat reads the real window", async () => {
  const buf = buildSyntheticMp4({ seconds: 6.6, moovPosition: "end", mdatBytes: 2000 });
  const server = await startRangeServer({ "/v.mp4": buf }, "ignore-range");
  try {
    const res = await mp4DurationSeconds(`${server.url}/v.mp4`, { headBytes: 512 });
    assert.equal(res.via, "after-mdat");
    assert.ok(Math.abs(res.seconds - 6.6) < 1e-6, `seconds=${res.seconds}`);
    // the reported mvhd offset is the real file offset although the server streamed from byte 0
    assert.equal(res.mvhd.offset, mvhdAt(buf));
    // bytesRead counts what the 200 server actually streamed (head + a sequential read past mdat)
    assert.ok(res.bytesRead >= buf.length, `bytesRead=${res.bytesRead}`);
    assert.ok(res.bytesRead <= 2 * buf.length + 512);
  } finally {
    await server.close();
  }
});

test("mp4DurationSeconds: a moov larger than the budget is clamped, then the tail scan finds the mvhd", async () => {
  const { ftyp, mvhdBox, mdat } = parts(9.2, 4096);
  const moov = paddedMoov(mvhdBox, Math.floor(2.5 * 1024 * 1024), 0); // mvhd is the LAST child
  const file = Buffer.concat([ftyp, moov, mdat]);
  const server = await startRangeServer({ "/huge.mp4": file }, "range");
  try {
    const maxTotalBytes = 3 * 1024 * 1024;
    const res = await mp4DurationSeconds(`${server.url}/huge.mp4`, { maxTotalBytes });
    assert.equal(res.via, "tail-1mib");
    assert.ok(Math.abs(res.seconds - 9.2) < 1e-6, `seconds=${res.seconds}`);
    assert.ok(res.bytesRead <= maxTotalBytes, `bytesRead=${res.bytesRead}`);
    assert.equal(res.mvhd.offset, mvhdAt(file));
    // head, clamped moov-range, tail-1mib
    const ranges = server.requests.map((r) => r.range);
    assert.equal(ranges.length, 3, ranges.join(" | "));
    assert.equal(ranges[2], `bytes=${file.length - 1024 * 1024}-${file.length - 1}`);
  } finally {
    await server.close();
  }
});

test("mp4DurationSeconds: maxMoovBytes caps the moov-range fetch even when the moov size is known", async () => {
  const { ftyp, mvhdBox, mdat } = parts(3.7, 4096);
  // mvhd beyond the 64 KiB head (100 KiB pad before it) inside a ~600 KiB moov.
  const moov = paddedMoov(mvhdBox, 100 * 1024, 500 * 1024);
  const file = Buffer.concat([ftyp, moov, mdat]);
  const server = await startRangeServer({ "/capped.mp4": file }, "range");
  try {
    const cap = 256 * 1024;
    const res = await mp4DurationSeconds(`${server.url}/capped.mp4`, { maxMoovBytes: cap });
    assert.equal(res.via, "moov-range");
    assert.ok(Math.abs(res.seconds - 3.7) < 1e-6);
    assert.equal(res.mvhd.offset, mvhdAt(file));
    // the known 600 KiB moov size does not override the cap
    assert.equal(server.requests[1]?.range, `bytes=${ftyp.length}-${ftyp.length + cap - 1}`);
    assert.ok(res.bytesRead <= 65536 + cap, `bytesRead=${res.bytesRead}`);
  } finally {
    await server.close();
  }
});

test("mp4DurationSeconds: no ftyp, mdat first → walks from offset 0 and uses after-mdat (old tool parity)", async () => {
  const { mvhdBox, mdat } = parts(7.4, 2000);
  const moov = paddedMoov(mvhdBox, 0, Math.floor(1.2 * 1024 * 1024)); // mvhd first; file > 1 MiB tail window
  const file = Buffer.concat([mdat, moov]); // no ftyp at all
  const server = await startRangeServer({ "/noftyp.mp4": file }, "range");
  try {
    const res = await mp4DurationSeconds(`${server.url}/noftyp.mp4`, { headBytes: 512 });
    assert.equal(res.via, "after-mdat");
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-6, `seconds=${res.seconds}`);
    assert.equal(res.mvhd.offset, mvhdAt(file));
    assert.ok(res.bytesRead < 1024 * 1024, `bytesRead=${res.bytesRead}`);
  } finally {
    await server.close();
  }
});
