// Builder for minimal but valid MP4 fixtures (ftyp + moov[mvhd] + mdat). Exported so
// the tutor-lms tests can reuse it. Only the boxes the probe needs are emitted.

/** Shape of a synthetic MP4 to build. */
export interface SyntheticMp4Options {
  seconds: number;
  /** mvhd timescale; default 1000. */
  timescale?: number;
  /** mvhd version; default 0. */
  version?: 0 | 1;
  /** Where the moov box sits relative to mdat; default 'start'. */
  moovPosition?: "start" | "end";
  /** mdat payload size in bytes; default 4096. */
  mdatBytes?: number;
  /** Emit mdat with a 64-bit largesize (size field == 1). */
  largeMdat?: boolean;
  /** Emit mdat with size field == 0 (extends to EOF). */
  mdatToEof?: boolean;
  /** Insert a 'free' box after ftyp. */
  freeBox?: boolean;
  /** Arbitrary bytes before ftyp (e.g. a 'DRM4XVAST' wrapper header). */
  prefix?: Buffer;
}

function box(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, payload]);
}

const FTYP = box(
  "ftyp",
  Buffer.concat([
    Buffer.from("isom", "latin1"),
    (() => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(0x200, 0);
      return b;
    })(),
    Buffer.from("isom", "latin1"),
    Buffer.from("mp41", "latin1"),
  ]),
);

function buildMvhd(seconds: number, timescale: number, version: 0 | 1): Buffer {
  const duration = Math.round(seconds * timescale);
  if (version === 1) {
    const payload = Buffer.alloc(112);
    payload.writeUInt8(1, 0); // version; flags stay zero
    payload.writeUInt32BE(timescale, 20);
    payload.writeBigUInt64BE(BigInt(duration), 24);
    return box("mvhd", payload); // box size 120
  }
  const payload = Buffer.alloc(100);
  payload.writeUInt8(0, 0); // version; flags stay zero
  payload.writeUInt32BE(timescale, 12);
  payload.writeUInt32BE(duration, 16);
  return box("mvhd", payload); // box size 108
}

function buildMdat(mdatBytes: number, largeMdat: boolean, toEof: boolean): Buffer {
  const payload = Buffer.alloc(mdatBytes, 0);
  if (toEof) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(0, 0); // size 0 → to EOF
    header.write("mdat", 4, "latin1");
    return Buffer.concat([header, payload]);
  }
  if (largeMdat) {
    const header = Buffer.alloc(16);
    header.writeUInt32BE(1, 0); // size == 1 → 64-bit largesize follows
    header.write("mdat", 4, "latin1");
    header.writeBigUInt64BE(BigInt(16 + mdatBytes), 8);
    return Buffer.concat([header, payload]);
  }
  return box("mdat", payload);
}

/** Build a synthetic MP4 buffer in the requested box order. */
export function buildSyntheticMp4(o: SyntheticMp4Options): Buffer {
  const timescale = o.timescale ?? 1000;
  const version = o.version ?? 0;
  const moovPosition = o.moovPosition ?? "start";
  const mdatBytes = o.mdatBytes ?? 4096;

  const parts: Buffer[] = [];
  if (o.prefix) parts.push(o.prefix);
  parts.push(FTYP);
  if (o.freeBox) parts.push(box("free", Buffer.alloc(8, 0)));

  const moov = box("moov", buildMvhd(o.seconds, timescale, version));
  const mdat = buildMdat(mdatBytes, o.largeMdat ?? false, o.mdatToEof ?? false);

  if (moovPosition === "start") parts.push(moov, mdat);
  else parts.push(mdat, moov);

  return Buffer.concat(parts);
}
