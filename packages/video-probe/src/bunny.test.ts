import { test } from "node:test";
import assert from "node:assert/strict";

import {
  bunnyDurationSeconds,
  BUNNY_REFERER,
  findBunnyEmbed,
  findJsonLdDuration,
  parseBunnyEmbedUrl,
  parseIsoDuration,
} from "./bunny.js";
import { hostRewritingFetch, startRangeServer } from "./test-utils/range-server.js";

const GUID = "abcdef12-3456-7890-abcd-ef1234567890";
const HEX32 = "abcdef0123456789abcdef0123456789";
const LIB = "12345";

test("parseBunnyEmbedUrl across the three hosts, with token passthrough", () => {
  assert.deepEqual(parseBunnyEmbedUrl(`https://iframe.mediadelivery.net/embed/123/${GUID}`), {
    libraryId: "123",
    videoId: GUID,
    embedUrl: `https://iframe.mediadelivery.net/embed/123/${GUID}`,
  });
  assert.deepEqual(parseBunnyEmbedUrl(`https://player.mediadelivery.net/play/456/${HEX32}`), {
    libraryId: "456",
    videoId: HEX32,
    embedUrl: `https://player.mediadelivery.net/play/456/${HEX32}`,
  });
  const withToken = parseBunnyEmbedUrl(`https://video.bunnycdn.com/embed/789/${GUID}?token=TOK&expires=99`);
  assert.equal(withToken?.libraryId, "789");
  assert.equal(withToken?.token, "TOK");
  assert.equal(withToken?.expires, "99");
});

test("parseBunnyEmbedUrl rejects non-Bunny hosts and bad paths", () => {
  assert.equal(parseBunnyEmbedUrl("https://youtube.com/watch?v=x"), null);
  assert.equal(parseBunnyEmbedUrl("https://iframe.mediadelivery.net/embed/abc/xyz"), null);
  assert.equal(parseBunnyEmbedUrl("not a url"), null);
});

test("findBunnyEmbed finds the first embed URL and decodes &amp;", () => {
  const html = `<div><iframe src="https://iframe.mediadelivery.net/embed/${LIB}/${GUID}?token=A&amp;expires=B"></iframe></div>`;
  const ref = findBunnyEmbed(html);
  assert.equal(ref?.libraryId, LIB);
  assert.equal(ref?.videoId, GUID);
  assert.equal(ref?.token, "A");
  assert.equal(ref?.expires, "B");
});

test("findBunnyEmbed supports player host and anchors", () => {
  const html = `<a href="https://player.mediadelivery.net/play/77/${HEX32}">watch</a>`;
  const ref = findBunnyEmbed(html);
  assert.equal(ref?.libraryId, "77");
  assert.equal(ref?.videoId, HEX32);
});

test("parseIsoDuration", () => {
  assert.equal(parseIsoDuration("PT1H27M4S"), 5224);
  assert.equal(parseIsoDuration("PT7S"), 7);
  assert.equal(parseIsoDuration("PT1M30.5S"), 90.5);
  assert.equal(parseIsoDuration("P1DT2H"), 93600);
  assert.equal(parseIsoDuration("garbage"), null);
  assert.equal(parseIsoDuration("P"), null);
});

test("findJsonLdDuration reads a VideoObject duration", () => {
  const html = `<html><script type="application/ld+json">
    {"@type":"VideoObject","name":"x","duration":"PT1M"}
  </script></html>`;
  assert.equal(findJsonLdDuration(html), 60);
  assert.equal(findJsonLdDuration("<html>no json</html>"), null);
});

const EMBED_HTML = `<!doctype html><html><head>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"VideoObject","duration":"PT7S"}</script>
</head><body><script>window.cdn="https://vz-abc123.b-cdn.net/${GUID}/";</script></body></html>`;

const MASTER = ["#EXTM3U", "#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360", "media.m3u8", ""].join("\n");

const MEDIA = [
  "#EXTM3U",
  "#EXT-X-TARGETDURATION:2",
  "#EXTINF:2.0,",
  "s0.ts",
  "#EXTINF:2.0,",
  "s1.ts",
  "#EXTINF:2.0,",
  "s2.ts",
  "#EXTINF:1.4,",
  "s3.ts",
  "#EXT-X-ENDLIST",
  "",
].join("\n");

function mainFiles(): Record<string, string> {
  return {
    [`/embed/${LIB}/${GUID}`]: EMBED_HTML,
    [`/${GUID}/playlist.m3u8`]: MASTER,
    [`/${GUID}/media.m3u8`]: MEDIA,
  };
}

test("bunnyDurationSeconds end-to-end: embed → pull zone → master → media, Referer asserted", async () => {
  const server = await startRangeServer(mainFiles(), "range");
  try {
    const fetchImpl = hostRewritingFetch({
      "iframe.mediadelivery.net": server.url,
      "vz-abc123.b-cdn.net": server.url,
    });
    const res = await bunnyDurationSeconds({ libraryId: LIB, videoId: GUID }, { fetchImpl });
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-9);
    assert.equal(res.pullZoneHost, "vz-abc123.b-cdn.net");
    assert.equal(res.segments, 4);
    assert.equal(res.jsonLdSeconds, 7);
    assert.ok(server.requests.length >= 3);
    for (const r of server.requests) {
      assert.equal(r.referer, BUNNY_REFERER, `Referer on ${r.url}`);
      assert.equal(r.cookie, undefined, "Bunny fetches must be cookie-free");
    }
  } finally {
    await server.close();
  }
});

test("bunnyDurationSeconds: a cached host skips the embed fetch", async () => {
  const server = await startRangeServer(mainFiles(), "range");
  try {
    const fetchImpl = hostRewritingFetch({
      "iframe.mediadelivery.net": server.url,
      "vz-abc123.b-cdn.net": server.url,
    });
    const hostCache = new Map<string, string>([[LIB, "vz-abc123.b-cdn.net"]]);
    const res = await bunnyDurationSeconds({ libraryId: LIB, videoId: GUID }, { fetchImpl, hostCache });
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-9);
    assert.equal(res.jsonLdSeconds, undefined);
    assert.ok(!server.requests.some((r) => r.url === `/embed/${LIB}/${GUID}`), "embed must not be fetched on a cache hit");
  } finally {
    await server.close();
  }
});

test("bunnyDurationSeconds: a 404 on a cached host re-resolves once", async () => {
  const main = await startRangeServer(mainFiles(), "range");
  const stale = await startRangeServer({}, "range"); // every path 404s
  try {
    const fetchImpl = hostRewritingFetch({
      "iframe.mediadelivery.net": main.url,
      "vz-abc123.b-cdn.net": main.url,
      "vz-stale.b-cdn.net": stale.url,
    });
    const hostCache = new Map<string, string>([[LIB, "vz-stale.b-cdn.net"]]);
    const res = await bunnyDurationSeconds({ libraryId: LIB, videoId: GUID }, { fetchImpl, hostCache });
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-9);
    assert.equal(res.pullZoneHost, "vz-abc123.b-cdn.net");
    assert.equal(hostCache.get(LIB), "vz-abc123.b-cdn.net");
    assert.equal(stale.requests.length, 1, "stale host hit exactly once");
    assert.ok(main.requests.some((r) => r.url === `/embed/${LIB}/${GUID}`), "embed re-fetched after 404");
  } finally {
    await main.close();
    await stale.close();
  }
});

test("bunnyDurationSeconds: a 403 on the embed retries with the lesson URL as Referer", async () => {
  const LESSON = "https://lesson.example/course/lesson/1/";
  let embedCalls = 0;
  const files: Record<string, string | ((req: import("node:http").IncomingMessage) => { status?: number; body?: string; contentType?: string })> = {
    [`/embed/${LIB}/${GUID}`]: (req) => {
      embedCalls++;
      if (req.headers.referer === BUNNY_REFERER) return { status: 403, body: "forbidden" };
      return { status: 200, body: EMBED_HTML, contentType: "text/html; charset=utf-8" };
    },
    [`/${GUID}/playlist.m3u8`]: MASTER,
    [`/${GUID}/media.m3u8`]: MEDIA,
  };
  const server = await startRangeServer(files, "range");
  try {
    const fetchImpl = hostRewritingFetch({
      "iframe.mediadelivery.net": server.url,
      "vz-abc123.b-cdn.net": server.url,
    });
    const res = await bunnyDurationSeconds({ libraryId: LIB, videoId: GUID }, { fetchImpl, lessonUrl: LESSON });
    assert.ok(Math.abs(res.seconds - 7.4) < 1e-9);
    assert.equal(embedCalls, 2);
    const embedReqs = server.requests.filter((r) => r.url === `/embed/${LIB}/${GUID}`);
    assert.equal(embedReqs.length, 2);
    assert.equal(embedReqs[0]?.referer, BUNNY_REFERER);
    assert.equal(embedReqs[1]?.referer, LESSON);
  } finally {
    await server.close();
  }
});

test("findBunnyEmbed accepts protocol-relative and bare-host embeds (old BUNNY_RE parity)", () => {
  const protoRel = findBunnyEmbed(`<iframe src="//iframe.mediadelivery.net/embed/${LIB}/${GUID}" allowfullscreen>`);
  assert.equal(protoRel?.libraryId, LIB);
  assert.equal(protoRel?.videoId, GUID);
  assert.equal(protoRel?.embedUrl, `https://iframe.mediadelivery.net/embed/${LIB}/${GUID}`);

  const bare = findBunnyEmbed(`<div data-player="iframe.mediadelivery.net/embed/${LIB}/${GUID}?token=T&amp;expires=9"></div>`);
  assert.equal(bare?.libraryId, LIB);
  assert.equal(bare?.token, "T");
  assert.equal(bare?.expires, "9");
  assert.equal(bare?.embedUrl, `https://iframe.mediadelivery.net/embed/${LIB}/${GUID}?token=T&expires=9`);

  // an explicit http: scheme is kept; a longer hostname is not a Bunny host
  assert.equal(findBunnyEmbed(`<a href="http://player.mediadelivery.net/play/7/${HEX32}">`)?.embedUrl, `http://player.mediadelivery.net/play/7/${HEX32}`);
  assert.equal(findBunnyEmbed(`<iframe src="https://x-iframe.mediadelivery.net/embed/${LIB}/${GUID}">`), null);
});

test("findBunnyEmbed decodes WordPress's &#038; (and &#38; / &#x26;) in the query", () => {
  for (const amp of ["&#038;", "&#38;", "&#x26;", "&amp;"]) {
    const ref = findBunnyEmbed(`<iframe src="https://iframe.mediadelivery.net/embed/${LIB}/${GUID}?token=abc${amp}expires=999">`);
    assert.equal(ref?.token, "abc", amp);
    assert.equal(ref?.expires, "999", amp);
    assert.equal(ref?.embedUrl, `https://iframe.mediadelivery.net/embed/${LIB}/${GUID}?token=abc&expires=999`, amp);
  }
});

test("parseBunnyEmbedUrl accepts a protocol-relative URL", () => {
  const ref = parseBunnyEmbedUrl(`//iframe.mediadelivery.net/embed/${LIB}/${GUID}?token=X`);
  assert.equal(ref?.libraryId, LIB);
  assert.equal(ref?.videoId, GUID);
  assert.equal(ref?.token, "X");
});
