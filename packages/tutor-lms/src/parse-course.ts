// Course-page parsing: port of clean() / parse_course() / the course-title
// chain from course_duration.py, generalised to Tutor LMS 4.x markup.

/** A parsed course outline: title plus ordered sections with lesson URLs. */
export interface CourseOutline {
  title: string | null;
  sections: { idx: number; title: string; lessonUrls: string[] }[];
  lessonCount: number;
}

// ---------------------------------------------------------------- entities

// Named HTML entities: the core set, the whole HTML 4 Latin-1 block, and the
// typographic / spacing / bidi entities that WordPress editors put into titles
// (&rlm; &lrm; &zwnj; &shy; &ensp; …). Numeric entities are handled generically
// below. Python's html.unescape (the old clean()) knows the full HTML5 table;
// this covers everything that realistically appears in course / lesson markup.
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  AMP: "&",
  lt: "<",
  LT: "<",
  gt: ">",
  GT: ">",
  quot: '"',
  QUOT: '"',
  apos: "'",
  // HTML 4 Latin-1 (U+00A0 .. U+00FF)
  nbsp: " ",
  iexcl: "¡",
  cent: "¢",
  pound: "£",
  curren: "¤",
  yen: "¥",
  brvbar: "¦",
  sect: "§",
  uml: "¨",
  copy: "©",
  COPY: "©",
  ordf: "ª",
  laquo: "«",
  not: "¬",
  shy: "­",
  reg: "®",
  REG: "®",
  macr: "¯",
  deg: "°",
  plusmn: "±",
  sup2: "²",
  sup3: "³",
  acute: "´",
  micro: "µ",
  para: "¶",
  middot: "·",
  cedil: "¸",
  sup1: "¹",
  ordm: "º",
  raquo: "»",
  frac14: "¼",
  frac12: "½",
  frac34: "¾",
  iquest: "¿",
  Agrave: "À",
  Aacute: "Á",
  Acirc: "Â",
  Atilde: "Ã",
  Auml: "Ä",
  Aring: "Å",
  AElig: "Æ",
  Ccedil: "Ç",
  Egrave: "È",
  Eacute: "É",
  Ecirc: "Ê",
  Euml: "Ë",
  Igrave: "Ì",
  Iacute: "Í",
  Icirc: "Î",
  Iuml: "Ï",
  ETH: "Ð",
  Ntilde: "Ñ",
  Ograve: "Ò",
  Oacute: "Ó",
  Ocirc: "Ô",
  Otilde: "Õ",
  Ouml: "Ö",
  times: "×",
  Oslash: "Ø",
  Ugrave: "Ù",
  Uacute: "Ú",
  Ucirc: "Û",
  Uuml: "Ü",
  Yacute: "Ý",
  THORN: "Þ",
  szlig: "ß",
  agrave: "à",
  aacute: "á",
  acirc: "â",
  atilde: "ã",
  auml: "ä",
  aring: "å",
  aelig: "æ",
  ccedil: "ç",
  egrave: "è",
  eacute: "é",
  ecirc: "ê",
  euml: "ë",
  igrave: "ì",
  iacute: "í",
  icirc: "î",
  iuml: "ï",
  eth: "ð",
  ntilde: "ñ",
  ograve: "ò",
  oacute: "ó",
  ocirc: "ô",
  otilde: "õ",
  ouml: "ö",
  divide: "÷",
  oslash: "ø",
  ugrave: "ù",
  uacute: "ú",
  ucirc: "û",
  uuml: "ü",
  yacute: "ý",
  thorn: "þ",
  yuml: "ÿ",
  // Latin Extended / spacing modifiers
  OElig: "Œ",
  oelig: "œ",
  Scaron: "Š",
  scaron: "š",
  Yuml: "Ÿ",
  fnof: "ƒ",
  circ: "ˆ",
  tilde: "˜",
  // Spaces, joiners and bidi marks
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwnj: "‌",
  zwj: "‍",
  lrm: "‎",
  rlm: "‏",
  // Punctuation and symbols
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  dagger: "†",
  Dagger: "‡",
  bull: "•",
  hellip: "…",
  permil: "‰",
  prime: "′",
  Prime: "″",
  lsaquo: "‹",
  rsaquo: "›",
  oline: "‾",
  frasl: "⁄",
  euro: "€",
  trade: "™",
  larr: "←",
  uarr: "↑",
  rarr: "→",
  darr: "↓",
  harr: "↔",
  minus: "−",
  infin: "∞",
  ne: "≠",
  le: "≤",
  ge: "≥",
  hearts: "♥",
};

// Entities that browsers (and Python's html.unescape) also recognise WITHOUT a
// trailing semicolon: the HTML 4 Latin-1 block plus amp / lt / gt / quot.
const LEGACY_NO_SEMICOLON = new Set<string>(
  Object.entries(NAMED_ENTITIES)
    .filter(([, v]) => {
      const c = v.codePointAt(0) ?? 0;
      return (c >= 0xa0 && c <= 0xff) || v === "&" || v === "<" || v === ">" || v === '"';
    })
    .map(([k]) => k),
);

// Numeric references in the C1 range are reinterpreted as Windows-1252 (the
// HTML5 rule; `&#150;` is a common en dash in old WordPress content).
const CP1252_CHARREFS: Record<number, string> = {
  0x80: "€",
  0x82: "‚",
  0x83: "ƒ",
  0x84: "„",
  0x85: "…",
  0x86: "†",
  0x87: "‡",
  0x88: "ˆ",
  0x89: "‰",
  0x8a: "Š",
  0x8b: "‹",
  0x8c: "Œ",
  0x8e: "Ž",
  0x91: "‘",
  0x92: "’",
  0x93: "“",
  0x94: "”",
  0x95: "•",
  0x96: "–",
  0x97: "—",
  0x98: "˜",
  0x99: "™",
  0x9a: "š",
  0x9b: "›",
  0x9c: "œ",
  0x9e: "ž",
  0x9f: "Ÿ",
};

/** Decode one numeric character reference the way html.unescape does. */
function decodeNumericRef(code: number): string {
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
  if (code === 0x0d) return "\r";
  const cp1252 = CP1252_CHARREFS[code];
  if (cp1252 !== undefined) return cp1252;
  const isControl = (code >= 0x01 && code <= 0x08) || code === 0x0b || (code >= 0x0e && code <= 0x1f) || code === 0x7f;
  const isNonCharacter = (code >= 0xfdd0 && code <= 0xfdef) || (code & 0xfffe) === 0xfffe;
  if (isControl || isNonCharacter) return "";
  return String.fromCodePoint(code);
}

/** Decode HTML entities (named table + legacy semicolon-less forms + numeric). */
function unescapeHtml(s: string): string {
  return s.replace(
    /&(#[xX][0-9a-fA-F]+;?|#[0-9]+;?|[a-zA-Z][a-zA-Z0-9]{0,31};?)/g,
    (match, ref: string): string => {
      if (ref.startsWith("#")) {
        const isHex = ref[1] === "x" || ref[1] === "X";
        const digits = ref.slice(isHex ? 2 : 1).replace(/;$/, "");
        const code = Number.parseInt(digits, isHex ? 16 : 10);
        return Number.isNaN(code) ? match : decodeNumericRef(code);
      }
      const hasSemicolon = ref.endsWith(";");
      const name = hasSemicolon ? ref.slice(0, -1) : ref;
      const exact = NAMED_ENTITIES[name];
      if (exact !== undefined && (hasSemicolon || LEGACY_NO_SEMICOLON.has(name))) return exact;
      // Longest legacy prefix, as the HTML spec and html.unescape do
      // ("&ampersand" → "&ersand"); otherwise leave the text untouched.
      for (let x = name.length - 1; x >= 2; x -= 1) {
        const prefix = name.slice(0, x);
        if (LEGACY_NO_SEMICOLON.has(prefix)) {
          return (NAMED_ENTITIES[prefix] ?? "") + name.slice(x) + (hasSemicolon ? ";" : "");
        }
      }
      return match;
    },
  );
}

// ---------------------------------------------------------------- cleanText

/**
 * Strip HTML tags, decode entities and collapse whitespace.
 * Port of clean() in course_duration.py.
 */
export function cleanText(s: string): string {
  const noTags = s.replace(/<[^>]+>/g, " ");
  const decoded = unescapeHtml(noTags);
  return decoded.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------- URL

/**
 * Reduce a lesson URL to its parent course URL; otherwise return the URL with a
 * trailing slash on the path and without a fragment (never sent to the server).
 * The query string of a course URL is kept, as the old tool fetched it verbatim.
 */
export function normalizeCourseUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const m = u.pathname.match(/^(.*\/courses\/[^/]+)\/lessons?(?:\/|$)/);
  if (m && m[1] !== undefined) {
    u.pathname = m[1] + "/";
    u.search = "";
    u.hash = "";
    return u.toString();
  }
  if (!u.pathname.endsWith("/")) {
    u.pathname = u.pathname + "/";
  }
  u.hash = "";
  return u.toString();
}

/** Resolve a possibly-relative href against the base URL; never throws. */
function resolveHref(href: string, baseUrl: string): string {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return href;
  }
}

// ---------------------------------------------------------------- title

/** Strip a trailing " – site" / " | site" suffix from a page title. */
function stripSiteSuffix(title: string): string {
  const seps = [" – ", " — ", " | ", " - "];
  let best = -1;
  for (const sep of seps) {
    const idx = title.indexOf(sep);
    if (idx >= 0 && (best === -1 || idx < best)) best = idx;
  }
  return (best >= 0 ? title.slice(0, best) : title).trim();
}

/** Extract the course title via h1 -> og:title -> <title> -> null. */
function extractCourseTitle(html: string): string | null {
  const h1 = /<h1[^>]*class="[^"]*tutor-course-details-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1 && h1[1] !== undefined) {
    const t = cleanText(h1[1]);
    if (t) return t;
  }
  const og =
    /<meta[^>]*property="og:title"[^>]*content="([^"]*)"[^>]*>/i.exec(html) ??
    /<meta[^>]*content="([^"]*)"[^>]*property="og:title"[^>]*>/i.exec(html);
  if (og && og[1] !== undefined) {
    const t = cleanText(og[1]);
    if (t) return t;
  }
  const ti = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (ti && ti[1] !== undefined) {
    const t = stripSiteSuffix(cleanText(ti[1]));
    if (t) return t;
  }
  return null;
}

// ---------------------------------------------------------------- sections

const HEADER_RE =
  /<h[2-6][^>]*class="[^"]*tutor-accordion-item-header[^"]*"[^>]*>([\s\S]*?)<\/h[2-6]>/;
const HEADER_RE_G = new RegExp(HEADER_RE.source, "g");
const LESSON_HREF_RE_G = /href="([^"]*\/lesson\/[^"]+)"/g;
// A class attribute whose token list contains exactly `tutor-accordion-item`
// (not `-header` / `-body`): the wrapper of one Tutor 4.x accordion block.
const BLOCK_CLASS_RE_G = /class="[^"]*tutor-accordion-item(?![-\w])[^"]*"/g;

/** Extract a section header's clean title from its inner HTML. */
function headerTitle(inner: string): string {
  const before = inner.split('<div class="tooltip-wrap')[0] ?? inner;
  return cleanText(before);
}

/** PRIMARY algorithm: one section per `tutor-accordion-item` block. */
function parseContainment(
  html: string,
  blockStarts: number[],
  baseUrl: string,
): CourseOutline["sections"] {
  const seen = new Set<string>();
  const sections: CourseOutline["sections"] = [];
  for (let i = 0; i < blockStarts.length; i += 1) {
    const start = blockStarts[i] ?? 0;
    const end = i + 1 < blockStarts.length ? (blockStarts[i + 1] ?? html.length) : html.length;
    const block = html.slice(start, end);

    const hm = HEADER_RE.exec(block);
    const title = hm && hm[1] !== undefined ? headerTitle(hm[1]) : "";

    const lessonUrls: string[] = [];
    const re = new RegExp(LESSON_HREF_RE_G.source, "g");
    let lm: RegExpExecArray | null;
    while ((lm = re.exec(block)) !== null) {
      const abs = resolveHref(lm[1] ?? "", baseUrl);
      if (seen.has(abs)) continue;
      seen.add(abs);
      lessonUrls.push(abs);
    }
    sections.push({ idx: i + 1, title, lessonUrls });
  }
  return sections;
}

/** FALLBACK algorithm: headers by position, lessons to nearest preceding one. */
function parseFallback(html: string, baseUrl: string): CourseOutline["sections"] {
  const heads: { pos: number; title: string }[] = [];
  const headRe = new RegExp(HEADER_RE_G.source, "g");
  let hm: RegExpExecArray | null;
  while ((hm = headRe.exec(html)) !== null) {
    heads.push({ pos: hm.index, title: headerTitle(hm[1] ?? "") });
  }

  const seen = new Set<string>();
  const ordered: { pos: number; url: string }[] = [];
  const lessonRe = new RegExp(LESSON_HREF_RE_G.source, "g");
  let lm: RegExpExecArray | null;
  while ((lm = lessonRe.exec(html)) !== null) {
    const abs = resolveHref(lm[1] ?? "", baseUrl);
    if (seen.has(abs)) continue;
    seen.add(abs);
    ordered.push({ pos: lm.index, url: abs });
  }

  const headList = heads.length ? heads : [{ pos: 0, title: "الدروس" }];
  const sections = headList.map((h, i) => ({
    idx: i + 1,
    title: h.title,
    pos: h.pos,
    lessonUrls: [] as string[],
  }));
  for (const l of ordered) {
    let target = sections[0]!;
    for (const s of sections) {
      if (s.pos <= l.pos) target = s;
      else break;
    }
    target.lessonUrls.push(l.url);
  }
  return sections.map(({ idx, title, lessonUrls }) => ({ idx, title, lessonUrls }));
}

/**
 * Parse a Tutor LMS course page into an outline.
 *
 * PRIMARY (containment): when the page uses `tutor-accordion-item` block
 * wrappers, each block becomes one section (header title + its own lesson
 * links, deduped globally in document order).
 *
 * FALLBACK (old algorithm): otherwise collect `tutor-accordion-item-header`
 * headers and `/lesson/` hrefs by byte position and assign each lesson to the
 * nearest preceding header (a single "الدروس" section when there are none).
 */
export function parseCourseHtml(html: string, baseUrl: string): CourseOutline {
  const title = extractCourseTitle(html);

  const blockStarts: number[] = [];
  const blockRe = new RegExp(BLOCK_CLASS_RE_G.source, "g");
  let bm: RegExpExecArray | null;
  while ((bm = blockRe.exec(html)) !== null) blockStarts.push(bm.index);

  const sections =
    blockStarts.length > 0
      ? parseContainment(html, blockStarts, baseUrl)
      : parseFallback(html, baseUrl);

  const lessonCount = sections.reduce((n, s) => n + s.lessonUrls.length, 0);
  return { title, sections, lessonCount };
}
