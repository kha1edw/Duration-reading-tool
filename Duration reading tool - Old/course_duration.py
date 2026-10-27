# -*- coding: utf-8 -*-
"""
حاسبة مدد الكورس (Tutor LMS) — تقرأ مدة كل فيديو من بياناته الوصفية مباشرة
دون تشغيله أو فك تشفيره.

الاستخدام:
    python course_duration.py <رابط صفحة الكورس>
    python course_duration.py            (يقرأ الرابط من الحافظة)

يدعم:
  - فيديوهات Bunny Stream (iframe.mediadelivery.net)  -> مجموع مقاطع HLS
  - فيديوهات DRM-X المغلّفة (Xvast_Video_URL / *.mp4)  -> صندوق mvhd
  - يستعير جلسة تسجيل الدخول من متصفّح Xvast (أو Chrome/Edge/Brave)
"""
import sys, os, re, json, base64, sqlite3, struct, ctypes, time, shutil, tempfile, html as ihtml
import ctypes.wintypes as wt
import urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
WORKERS = 8

# متصفّحات مرشّحة (الأولوية لـ Xvast) : (اسم, مسار User Data)
LOCALAPP = os.environ.get("LOCALAPPDATA", "")
APPDATA  = os.environ.get("APPDATA", "")
BROWSERS = [
    ("Xvast",  os.path.join(LOCALAPP, r"Xvast\User Data")),
    ("Chrome", os.path.join(LOCALAPP, r"Google\Chrome\User Data")),
    ("Edge",   os.path.join(LOCALAPP, r"Microsoft\Edge\User Data")),
    ("Brave",  os.path.join(LOCALAPP, r"BraveSoftware\Brave-Browser\User Data")),
]

# ---------------------------------------------------------------- تشفير الكوكيز
class _BLOB(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

def _dpapi(data):
    bi = _BLOB(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    bo = _BLOB()
    if not ctypes.windll.crypt32.CryptUnprotectData(ctypes.byref(bi), None, None, None, None, 0, ctypes.byref(bo)):
        raise ctypes.WinError()
    out = ctypes.string_at(bo.pbData, int(bo.cbData)); ctypes.windll.kernel32.LocalFree(bo.pbData)
    return out

_bcrypt = ctypes.windll.bcrypt
class _AUTH(ctypes.Structure):
    _fields_ = [("cbSize", ctypes.c_ulong), ("dwInfoVersion", ctypes.c_ulong),
        ("pbNonce", ctypes.c_void_p), ("cbNonce", ctypes.c_ulong),
        ("pbAuthData", ctypes.c_void_p), ("cbAuthData", ctypes.c_ulong),
        ("pbTag", ctypes.c_void_p), ("cbTag", ctypes.c_ulong),
        ("pbMacContext", ctypes.c_void_p), ("cbMacContext", ctypes.c_ulong),
        ("cbAAD", ctypes.c_ulong), ("cbData", ctypes.c_ulonglong), ("dwFlags", ctypes.c_ulong)]

def _aes_gcm(key, nonce, ct, tag):
    hAlg = ctypes.c_void_p()
    _bcrypt.BCryptOpenAlgorithmProvider(ctypes.byref(hAlg), ctypes.c_wchar_p("AES"), None, 0)
    mode = ctypes.create_unicode_buffer("ChainingModeGCM")
    _bcrypt.BCryptSetProperty(hAlg, ctypes.c_wchar_p("ChainingMode"),
        ctypes.cast(mode, ctypes.POINTER(ctypes.c_char)), (len("ChainingModeGCM")+1)*2, 0)
    hKey = ctypes.c_void_p(); kb = ctypes.create_string_buffer(key, len(key))
    if _bcrypt.BCryptGenerateSymmetricKey(hAlg, ctypes.byref(hKey), None, 0,
            ctypes.cast(kb, ctypes.POINTER(ctypes.c_char)), len(key), 0) != 0:
        raise OSError("BCryptGenerateSymmetricKey failed")
    nb = ctypes.create_string_buffer(nonce, len(nonce)); tb = ctypes.create_string_buffer(tag, len(tag))
    info = _AUTH(); info.cbSize = ctypes.sizeof(_AUTH); info.dwInfoVersion = 1
    info.pbNonce = ctypes.cast(nb, ctypes.c_void_p); info.cbNonce = len(nonce)
    info.pbTag = ctypes.cast(tb, ctypes.c_void_p); info.cbTag = len(tag)
    ib = ctypes.create_string_buffer(ct, len(ct)); ob = ctypes.create_string_buffer(len(ct)); res = ctypes.c_ulong(0)
    st = _bcrypt.BCryptDecrypt(hKey, ctypes.cast(ib, ctypes.POINTER(ctypes.c_char)), len(ct),
        ctypes.byref(info), None, 0, ctypes.cast(ob, ctypes.POINTER(ctypes.c_char)), len(ct), ctypes.byref(res), 0)
    _bcrypt.BCryptDestroyKey(hKey); _bcrypt.BCryptCloseAlgorithmProvider(hAlg, 0)
    if st != 0: raise OSError("BCryptDecrypt failed 0x%x" % (st & 0xffffffff))
    return ob.raw[:res.value]

def _copy_locked(src, dst):
    try:
        shutil.copy2(src, dst); return
    except Exception:
        pass
    # نسخ يحترم مشاركة الملف المفتوح من المتصفّح
    if ctypes.windll.kernel32.CopyFileW(ctypes.c_wchar_p(src), ctypes.c_wchar_p(dst), False) == 0:
        raise ctypes.WinError()

def _aes_key(user_data):
    ls = json.load(open(os.path.join(user_data, "Local State"), encoding="utf-8"))
    enc = base64.b64decode(ls["os_crypt"]["encrypted_key"])
    if enc[:5] == b"DPAPI": enc = enc[5:]
    return _dpapi(enc)

def _decrypt(enc, key):
    if enc[:3] in (b"v10", b"v11"):
        pt = _aes_gcm(key, enc[3:15], enc[15:-16], enc[-16:])
        if len(pt) > 32 and any(b < 9 or 13 < b < 32 for b in pt[:32]):
            pt = pt[32:]   # حذف بادئة sha256(domain) في إصدارات كروم الحديثة
        return pt.decode("utf-8", "replace")
    return _dpapi(enc).decode("utf-8", "replace")

def load_cookies(user_data, domain):
    """يرجّع (cookie_header, logged_in?) لنطاق معيّن من ملف تعريف متصفّح."""
    ck = os.path.join(user_data, "Default", "Network", "Cookies")
    if not os.path.exists(ck): ck = os.path.join(user_data, "Default", "Cookies")
    if not os.path.exists(ck): return None, False
    tmp = os.path.join(tempfile.gettempdir(), "cdur_ck_%d.db" % (time.time()*1000))
    _copy_locked(ck, tmp)
    try:
        key = _aes_key(user_data)
        con = sqlite3.connect(tmp); cur = con.cursor()
        cur.execute("SELECT name,encrypted_value FROM cookies WHERE host_key LIKE ?", ("%"+domain+"%",))
        rows = cur.fetchall(); con.close()
    finally:
        try: os.remove(tmp)
        except: pass
    parts = []; logged = False
    for name, ev in rows:
        try: val = _decrypt(ev, key)
        except Exception: continue
        parts.append("%s=%s" % (name, val))
        if name.startswith("wordpress_logged_in") or name.startswith("wordpress_sec"): logged = True
    return ("; ".join(parts) if parts else None), logged

# ---------------------------------------------------------------- HTTP
def http(url, cookie=None, referer=None, tries=3):
    h = {"User-Agent": UA, "Accept-Encoding": "identity"}
    if cookie: h["Cookie"] = cookie
    if referer: h["Referer"] = referer
    last = None
    for i in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=45) as r:
                return r.read().decode("utf-8", "replace")
        except Exception as e:
            last = e; time.sleep(0.6*(i+1))
    raise last

def http_range(url, a, b, referer=None, timeout=25, deadline=30, tries=3):
    h = {"User-Agent": UA, "Accept-Encoding": "identity", "Range": "bytes=%d-%d" % (a, b)}
    if referer: h["Referer"] = referer
    last = None
    for attempt in range(tries):
        try:
            r = urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=timeout)
            cr = r.headers.get("Content-Range"); total = int(cr.split("/")[-1]) if cr else None
            start = time.time(); chunks = []; want = b-a+1
            while True:
                if time.time()-start > deadline: break
                c = r.read(131072)
                if not c: break
                chunks.append(c)
            buf = b"".join(chunks)
            if buf: return buf, total
        except Exception as e:
            last = e
        time.sleep(0.7*(attempt+1))
    raise last or RuntimeError("empty range response")

# ---------------------------------------------------------------- تحليل صفحة الكورس
def clean(s):
    s = re.sub(r"<[^>]+>", " ", s); s = ihtml.unescape(s)
    return re.sub(r"\s+", " ", s).strip()

def parse_course(html, base_url):
    heads = []
    for m in re.finditer(r'<h[34] class="tutor-accordion-item-header[^"]*">(.*?)</h[34]>', html, re.S):
        title = re.split(r'<div class="tooltip-wrap', m.group(1))[0]
        heads.append((m.start(), clean(title)))
    lessons = []
    for m in re.finditer(r'<a[^>]+href="([^"]*/lesson/[^"]+)"', html):
        lessons.append((m.start(), urllib.parse.urljoin(base_url, m.group(1))))
    seen = set(); ordered = []
    for pos, url in lessons:
        if url in seen: continue
        seen.add(url); ordered.append((pos, url))
    if not heads: heads = [(0, "الدروس")]
    secs = [{"idx": i+1, "title": t, "pos": p, "lessons": []} for i, (p, t) in enumerate(heads)]
    for pos, url in ordered:
        sec = secs[0]
        for s in secs:
            if s["pos"] <= pos: sec = s
            else: break
        sec["lessons"].append(url)
    for s in secs: del s["pos"]
    return secs

BUNNY_RE = re.compile(r'iframe\.mediadelivery\.net/embed/(\d+)/([0-9a-f\-]{32,40})')
XVAST_RE = re.compile(r'<div id="Xvast_Video_URL"[^>]*>(.*?)</div>', re.S)
BCDN_RE  = re.compile(r'https?://([a-z0-9\-]+\.b-cdn\.net)')
TITLE_RE = re.compile(r'<h1[^>]*class="[^"]*tutor-lesson[^"]*"[^>]*>(.*?)</h1>', re.S)

def lesson_title(html, url):
    m = TITLE_RE.search(html)
    if m: return clean(m.group(1))
    m = re.search(r"<title>(.*?)</title>", html, re.S)
    if m: return clean(m.group(1)).split("&#8211;")[0].split(" – ")[0].strip()
    return urllib.parse.unquote(url.rstrip("/").split("/")[-1])

# ---------------------------------------------------------------- حساب المدة
EXTINF = re.compile(r'^#EXTINF:([0-9.]+)', re.M)
STREAM = re.compile(r'^#EXT-X-STREAM-INF.*\n(.+)$', re.M)
_bunny_host = [None]

def bunny_seconds(lib, guid):
    host = _bunny_host[0]
    if not host:
        try:
            emb = http("https://iframe.mediadelivery.net/embed/%s/%s" % (lib, guid),
                       referer="https://iframe.mediadelivery.net/")
            m = BCDN_RE.search(emb)
            if m: host = _bunny_host[0] = m.group(1)
        except Exception: pass
    if not host: raise RuntimeError("Bunny CDN host not found")
    ref = "https://iframe.mediadelivery.net/"
    master = http("https://%s/%s/playlist.m3u8" % (host, guid), referer=ref)
    if "#EXTINF" in master:
        return sum(float(x) for x in EXTINF.findall(master))
    v = STREAM.search(master).group(1).strip().split("?")[0]
    media = http("https://%s/%s/%s" % (host, guid, v), referer=ref)
    return sum(float(x) for x in EXTINF.findall(media))

def _mvhd(buf, i):
    ver = buf[i+4]
    if ver == 1:
        ts = struct.unpack(">I", buf[i+24:i+28])[0]; du = struct.unpack(">Q", buf[i+28:i+36])[0]
    else:
        ts = struct.unpack(">I", buf[i+16:i+20])[0]; du = struct.unpack(">I", buf[i+20:i+24])[0]
    return du/ts if ts else None

def mp4_seconds(url):
    ref = "https://students.theh2academy.com/"
    head, total = http_range(url, 0, 65535, ref)
    if not total: raise RuntimeError("no size")
    p = head.find(b'ftyp'); off = p-4 if p >= 4 else 0; guard = 0
    while off+8 <= len(head) and guard < 64:
        guard += 1
        size = struct.unpack(">I", head[off:off+4])[0]; typ = head[off+4:off+8]
        nxt = off+(struct.unpack(">Q", head[off+8:off+16])[0] if size == 1 else size) if size else None
        if typ == b'moov':
            i = head.find(b'mvhd', off)
            if i >= 0 and i+36 <= len(head):
                s = _mvhd(head, i)
                if s: return s, total
            end = nxt if nxt else off+8*1024*1024
            buf, _ = http_range(url, off, min(total-1, end-1), ref)
            i = buf.find(b'mvhd')
            if i >= 0:
                s = _mvhd(buf, i)
                if s: return s, total
            break
        if typ == b'mdat':
            if nxt is None: break
            buf, _ = http_range(url, nxt, min(total-1, nxt+262143), ref)
            i = buf.find(b'mvhd')
            if i >= 0:
                s = _mvhd(buf, i)
                if s: return s, total
            break
        if nxt is None or nxt <= off: break
        off = nxt
    for win in (1024*1024, 5*1024*1024):
        a = max(0, total-win); buf, _ = http_range(url, a, total-1, ref)
        i = buf.rfind(b'mvhd')
        if i >= 0 and i+36 <= len(buf):
            s = _mvhd(buf, i)
            if s and s > 0: return s, total
        if a == 0: break
    raise RuntimeError("mvhd not found")

def lesson_duration(url, cookie):
    html = http(url, cookie=cookie)
    title = lesson_title(html, url)
    b = BUNNY_RE.search(html); x = XVAST_RE.search(html)
    try:
        if b:
            sec = bunny_seconds(b.group(1), b.group(2))
            return {"title": title, "seconds": round(sec, 1), "type": "bunny"}
        if x:
            src = x.group(1).strip()
            if src:
                sec, _ = mp4_seconds(src)
                return {"title": title, "seconds": round(sec, 1), "type": "drmx"}
        # مصدر mp4 مباشر داخل <source> أو <video>
        m = re.search(r'<source[^>]+src="([^"]+\.mp4[^"]*)"', html) or re.search(r'<video[^>]+src="([^"]+\.mp4[^"]*)"', html)
        if m:
            sec, _ = mp4_seconds(urllib.parse.urljoin(url, m.group(1)))
            return {"title": title, "seconds": round(sec, 1), "type": "mp4"}
        return {"title": title, "seconds": 0.0, "type": "none"}
    except Exception as e:
        return {"title": title, "seconds": None, "type": "error", "error": str(e)[:150]}

# ---------------------------------------------------------------- الإخراج
def hms(s):
    s = int(round(s or 0)); h = s//3600; m = (s % 3600)//60; x = s % 60
    return ("%d:%02d:%02d" % (h, m, x)) if h else ("%d:%02d" % (m, x))

def main():
    url = sys.argv[1] if len(sys.argv) > 1 else _clipboard()
    if not url or "http" not in url:
        print("استخدم:  python course_duration.py <رابط الكورس>"); return 2
    url = url.strip()
    host = urllib.parse.urlparse(url).hostname or ""
    domain = ".".join(host.split(".")[-2:]) if host.count(".") >= 1 else host
    print("النطاق:", domain)

    cookie = None
    for name, ud in BROWSERS:
        if not os.path.isdir(ud): continue
        try:
            c, logged = load_cookies(ud, domain)
        except Exception as e:
            print("  (%s: تعذّر قراءة الكوكيز — %s)" % (name, str(e)[:60])); continue
        if c and logged:
            cookie = c; print("الجلسة: مسجّلة الدخول عبر %s ✓" % name); break
        elif c and not cookie:
            cookie = c; print("الجلسة: كوكيز %s (بدون تأكيد تسجيل دخول)" % name)
    if not cookie:
        print("تحذير: لم أجد جلسة مسجّلة الدخول — قد لا تظهر الدروس المقيّدة.")

    print("جلب صفحة الكورس ...")
    chtml = http(url, cookie=cookie)
    secs = parse_course(chtml, url)
    flat = [(s["idx"], l) for s in secs for l in s["lessons"]]
    print("العثور على %d قسماً و%d درساً. جاري قراءة المدد ..." % (len(secs), len(flat)))

    results = {}
    done = [0]
    def work(u): return u, lesson_duration(u, cookie)
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        futs = [ex.submit(work, u) for _, u in flat]
        for f in as_completed(futs):
            u, r = f.result(); results[u] = r; done[0] += 1
            if done[0] % 10 == 0 or done[0] == len(flat):
                print("  %d/%d" % (done[0], len(flat)))

    # جولات إعادة على الدروس الفاشلة (أخطاء شبكة عابرة)
    for rnd in range(3):
        bad = [u for u, r in results.items() if r.get("type") == "error" or r.get("seconds") is None]
        if not bad: break
        print("إعادة محاولة %d درساً فشلت (جولة %d) ..." % (len(bad), rnd+1))
        with ThreadPoolExecutor(max_workers=4) as ex:
            for f in as_completed([ex.submit(work, u) for u in bad]):
                u, r = f.result(); results[u] = r
    still = [u for u, r in results.items() if r.get("type") == "error"]
    if still: print("تعذّر حساب %d درساً نهائياً." % len(still))

    # تقرير
    slug = urllib.parse.unquote(url.rstrip("/").split("/")[-1]) or "course"
    slug = re.sub(r'[\\/:*?"<>|]+', "_", slug)[:60]
    outdir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "reports")
    os.makedirs(outdir, exist_ok=True)
    csv_p = os.path.join(outdir, slug + ".csv")
    html_p = os.path.join(outdir, slug + ".html")

    import csv
    grand = 0.0; gv = 0; gl = 0; blocks = []
    with open(csv_p, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f); w.writerow(["القسم", "#", "عنوان الدرس", "المدة", "ثوانٍ", "النوع"])
        for s in secs:
            ss = 0.0; nv = 0; rows_html = ""
            for i, u in enumerate(s["lessons"], 1):
                r = results.get(u, {}); sec = r.get("seconds"); typ = r.get("type", "?")
                isv = sec and typ not in ("none", "error")
                if isv: ss += sec; nv += 1
                w.writerow(["%d. %s" % (s["idx"], s["title"]), i, r.get("title", ""),
                            hms(sec) if isv else ("خطأ" if typ == "error" else "بلا فيديو"),
                            int(round(sec)) if sec else 0, typ])
                rows_html += "<tr><td class=n>%d</td><td>%s</td><td class=d>%s</td></tr>" % (
                    i, ihtml.escape(r.get("title", "")), hms(sec) if isv else "—")
            grand += ss; gv += nv; gl += len(s["lessons"])
            blocks.append("<div class=sec><h2>%d. %s <span class=badge>%d درس · %s</span></h2><table>%s</table></div>" % (
                s["idx"], ihtml.escape(s["title"]), len(s["lessons"]), hms(ss), rows_html))
            print("  [%s] القسم %d: %s (%d/%d فيديو)" % (hms(ss), s["idx"], s["title"], nv, len(s["lessons"])))
        w.writerow([]); w.writerow(["الإجمالي", "", "", hms(grand), int(round(grand)), "%.1f ساعة" % (grand/3600)])

    doc = ("<!doctype html><html lang=ar dir=rtl><meta charset=utf-8><title>%s</title>"
        "<style>body{font-family:Segoe UI,Tahoma,sans-serif;background:#0f1420;color:#e6e9ef;padding:22px}"
        "h1{text-align:center}.total{text-align:center;background:#1b2436;max-width:680px;margin:14px auto;padding:14px;border-radius:12px;font-size:19px}"
        ".total b{color:#4ade80;font-size:25px}.sec{max-width:900px;margin:16px auto;background:#151b28;border:1px solid #232c40;border-radius:12px;padding:10px 16px}"
        "h2{font-size:16px;border-bottom:1px solid #232c40;padding-bottom:6px}.badge{float:left;font-size:12px;color:#93c5fd;font-weight:normal;background:#1e293b;padding:2px 9px;border-radius:20px}"
        "table{width:100%%;border-collapse:collapse;font-size:14px}td{padding:5px 8px;border-bottom:1px solid #1e2635}.n{color:#64748b;width:34px}.d{text-align:left;color:#fbbf24;width:86px}</style>"
        "<h1>%s</h1><div class=total>%d درساً · %d فيديو · المدة الكلية <b>%s</b> (%.1f ساعة)</div>%s</html>") % (
        slug, ihtml.escape(slug), gl, gv, hms(grand), grand/3600, "".join(blocks))
    open(html_p, "w", encoding="utf-8").write(doc)

    print("\n" + "="*60)
    print("الإجمالي: %d درساً · %d فيديو · المدة الكلية = %s (%.1f ساعة)" % (gl, gv, hms(grand), grand/3600))
    print("="*60)
    print("CSV :", csv_p)
    print("HTML:", html_p)
    try: os.startfile(html_p)
    except Exception: pass
    return 0

def _clipboard():
    try:
        import subprocess
        return subprocess.check_output(["powershell", "-NoProfile", "-Command", "Get-Clipboard"],
                                       text=True, encoding="utf-8").strip()
    except Exception:
        return ""

if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    sys.exit(main())
