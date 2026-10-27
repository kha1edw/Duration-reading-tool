/* ============================================================================
   Generic Learning Platform Analysis Engine  —  CourseExtractor v3
   محرّك عام لتحليل صفحات الدورات التعليمية (يعمل داخل متصفّحك وأنت مسجّل دخولك)

   الفلسفة المعمارية:
     - يعمل داخل جلسة المستخدم المُصادَقة (يحلّ المصادقة + SPA + مصدر البيانات).
     - محرّك متعدّد الاستراتيجيات: كل استراتيجية "خبير" يُنتج نموذجاً موحّداً + ثقة،
       والمنسّق يختار الأعلى ثقةً (StructuredData ← DomPattern ← Heuristic).
     - نموذج بيانات موحّد (CourseModel) نقطة الالتقاء بين كل الطرق.
     - قابل للتوسّع عبر Platform Plugins دون تعديل القلب.

   الاستخدام:
     1) افتح صفحة الكورس (أو لوحة التحكم) وأنت مسجّل دخولك.
     2) F12 ← Console ← الصق كامل هذا الملف ← Enter.
     3) من اللوحة العائمة: "قراءة هذه الصفحة" أو "زحف كل الكورسات".
   ============================================================================ */
(function () {
  'use strict';
  if (window.__glpae) { try { document.getElementById('glpae-box').scrollIntoView(); } catch (e) {} }
  window.__glpae = true;

  /* ======================= 1. أدوات مشتركة (Shared Kernel) ================= */
  var U = {
    LINE_DUR: /^\s*(?:\d{1,2}:)?[0-5]?\d:[0-5]\d\s*$/,
    IN_DUR: /(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)/,
    ISO: /^P(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i,
    SUMMARY: /(طالب مشترك|طلاب مشتركون|بواسطة|آخر تحديث|instructor|enrolled|students?|last updated|rating|تقييم|reviews?)/i,
    COUNT_TAIL: /\d+\s*(?:دروس|درس(?:ًا|اً)?|محاضرات|محاضرة|فيديوهات|فيديو|حلقات|حلقة|lessons?|lectures?|videos?|episodes?)\b/i,
    SECTION: /^\s*(?:القسم|الوحدة|الفصل|الجزء|المحور|الأسبوع|section|module|chapter|unit|week|قسم)\b/i,
    WATCHED: /[✓✔✅☑]|\b(?:completed?|watched|finished|viewed)\b|مكتمل|اكتمل|تمت\s*(?:المشاهدة|مشاهدته)/i,
    LOCKED: /[🔒]|\block(?:ed)?\b|مغلق|مقفل/i,
    arDigits: function (s) {
      return String(s).replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 0x0660; })
                      .replace(/[۰-۹]/g, function (c) { return c.charCodeAt(0) - 0x06F0; });
    },
    toSec: function (h, m, s) { return (parseInt(h || 0, 10) * 3600) + (parseInt(m, 10) * 60) + parseInt(s, 10); },
    isoToSec: function (v) {
      var m = U.ISO.exec(v || ''); if (!m) return null;
      var s = (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0); return s > 0 ? s : null;
    },
    fmt: function (sec) {
      sec = Math.round(sec || 0);
      var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60,
          p = function (n) { return (n < 10 ? '0' : '') + n; };
      return (h > 0 ? h + ':' : '') + p(m) + ':' + p(s);
    },
    human: function (sec) {
      sec = Math.round(sec || 0);
      var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60, parts = [];
      if (h) parts.push(h + ' ساعة'); if (m) parts.push(m + ' دقيقة'); if (!h && !m) parts.push(s + ' ثانية');
      return parts.join(' و ');
    },
    visible: function (el) {
      if (!el) return false;
      if (el.offsetParent !== null) return true;
      var r = el.getClientRects(); return !!(r && r.length);
    },
    clean: function (t) { return U.arDigits(t || '').replace(/\s+/g, ' ').trim(); },
    sleep: function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  };

  /* ======================= 2. النموذج الموحّد (CourseModel) ================ */
  // { course:{title,instructor,description}, sections:[{title, lessons:[{name,secs,status}]}],
  //   totals:{sections,lessons,videos,secs}, strategy, confidence, warnings:[] }
  function buildModel(courseTitle, sections, strategy, extra) {
    var lessons = 0, videos = 0, secs = 0, warnings = (extra && extra.warnings) || [];
    sections.forEach(function (s) {
      s.secs = 0; s.videos = 0;
      s.lessons.forEach(function (l) {
        lessons++;
        if (l.secs && l.secs > 0) { videos++; s.videos++; s.secs += l.secs; secs += l.secs; }
      });
    });
    return {
      course: { title: courseTitle || '' },
      sections: sections,
      totals: { sections: sections.length, lessons: lessons, videos: videos, secs: secs },
      strategy: strategy,
      confidence: 0,
      warnings: warnings
    };
  }

  /* ======================= 3. مساعدات وقت التشغيل (Runtime) ================ */
  function expandAll(doc) {
    var count = 0, sels = ['[aria-expanded="false"]', 'details:not([open]) > summary',
      '[class*="accordion"] [class*="header"]', '[class*="collapse"] [class*="head"]'];
    sels.forEach(function (sel) {
      try {
        doc.querySelectorAll(sel).forEach(function (e) {
          var r = e.getBoundingClientRect ? e.getBoundingClientRect() : { width: 200, top: 200 };
          if (r.width >= 60 && r.top > 90) { try { e.click(); count++; } catch (x) {} }
        });
      } catch (x) {}
    });
    try { doc.querySelectorAll('details:not([open])').forEach(function (d) { d.open = true; count++; }); } catch (x) {}
    return count;
  }

  // تمرير كل الحاويات القابلة للتمرير (يحمّل الكسول ويكشف القوائم الافتراضية)
  async function autoScroll(win, doc, onStep) {
    var containers = [doc.scrollingElement || doc.documentElement];
    try {
      doc.querySelectorAll('*').forEach(function (el) {
        if (el.scrollHeight > el.clientHeight + 40) {
          var st = getComputedStyle(el).overflowY;
          if (st === 'auto' || st === 'scroll') containers.push(el);
        }
      });
    } catch (e) {}
    for (var c = 0; c < containers.length; c++) {
      var el = containers[c], last = -1, guard = 0;
      try {
        el.scrollTop = 0; await U.sleep(120);
        while (guard++ < 80) {
          if (onStep) onStep();
          el.scrollTop = Math.min(el.scrollTop + (el.clientHeight || 600) * 0.85, el.scrollHeight);
          await U.sleep(90);
          if (el.scrollTop === last) break;
          last = el.scrollTop;
        }
        el.scrollTop = 0;
      } catch (e) {}
    }
  }

  /* ======================= 4. الاستراتيجيات (Strategies) =================== */
  // كل استراتيجية: { name, trust, canRun(ctx), run(ctx) -> CourseModel|null }

  // ---- 4.1 StructuredData: بيانات منظّمة جاهزة (JSON-LD / حالة أولية) ----
  var StructuredData = {
    name: 'structured-data', trust: 0.9,
    _collectJson: function () {
      var blobs = [];
      try {
        document.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
          try { blobs.push(JSON.parse(s.textContent)); } catch (e) {}
        });
      } catch (e) {}
      ['__NEXT_DATA__', '__NUXT__', '__INITIAL_STATE__', '__APOLLO_STATE__', '__PRELOADED_STATE__'].forEach(function (k) {
        try { if (window[k]) blobs.push(window[k]); } catch (e) {}
      });
      return blobs;
    },
    // يجمع عناصر تشبه الدرس: كائن فيه اسم + مدة (ISO أو ثوانٍ)
    _harvest: function (node, out, depth) {
      if (!node || depth > 8 || out.length > 5000) return;
      if (Array.isArray(node)) { for (var i = 0; i < node.length; i++) this._harvest(node[i], out, depth + 1); return; }
      if (typeof node !== 'object') return;
      var name = node.name || node.title || node.lessonTitle || node.label;
      var dur = null;
      ['duration', 'timeRequired', 'length', 'videoDuration', 'durationInSeconds', 'lengthSeconds'].forEach(function (k) {
        if (dur != null || node[k] == null) return;
        var v = node[k];
        if (typeof v === 'number' && v > 0 && v < 86400) dur = v > 3600 * 24 ? null : v; // ثوانٍ
        else if (typeof v === 'string') { var iso = U.isoToSec(v); if (iso) dur = iso; else { var mm = U.IN_DUR.exec(v); if (mm && U.LINE_DUR.test(v.trim())) dur = U.toSec(mm[1], mm[2], mm[3]); } }
      });
      if (name && typeof name === 'string' && dur) out.push({ name: U.clean(name).slice(0, 120), secs: dur });
      for (var key in node) { if (Object.prototype.hasOwnProperty.call(node, key)) this._harvest(node[key], out, depth + 1); }
    },
    canRun: function () { return this._collectJson().length > 0; },
    run: function () {
      var blobs = this._collectJson(), out = [], self = this;
      blobs.forEach(function (b) { self._harvest(b, out, 0); });
      // إزالة التكرار
      var seen = {}, lessons = [];
      out.forEach(function (l) { var k = l.name + '|' + l.secs; if (!seen[k]) { seen[k] = 1; lessons.push(l); } });
      if (lessons.length < 3) return null;
      return buildModel(pickCourseTitle(document), [{ title: 'الدروس', lessons: lessons }], self.name,
        { warnings: ['البنية من بيانات منظّمة — قد لا تعكس تقسيم الأقسام'] });
    }
  };

  // ---- 4.2 DomPattern: التعرّف على أنماط الـDOM (العمود الفقري) ----
  var DomPattern = {
    name: 'dom-pattern', trust: 0.75,
    ROW_STOP: { BUTTON: 1, LI: 1, A: 1 },
    // يجد صف الدرس الحاوي لعقدة مدة، ويرجّع {row, name}
    _rowOf: function (durNode, durText) {
      var el = durNode.parentElement, row = null, label = '';
      for (var i = 0; i < 9 && el; i++) {
        var it = U.clean(el.innerText || '');
        if (it.length > 4 && it.length < 200) label = it;
        if (this.ROW_STOP[el.tagName] || (el.getAttribute && el.getAttribute('role') === 'listitem')) { row = el; break; }
        el = el.parentElement;
      }
      row = row || durNode.parentElement;
      var name = label.replace(durText, ' ')
                      .replace(/[✓✔✅☑🔒]/g, ' ')
                      .replace(/\s+/g, ' ').trim()
                      .replace(/^\d{1,3}\s+(?=\d)/, '')
                      .replace(/^[\s\-–—•:|]+|[\s\-–—•:|]+$/g, '');
      return { row: row, name: name, label: label };
    },
    // يجمع صفوف الدروس المرئية (يزيل النسخ المتجاوبة المخفية)
    _collect: function (doc, store) {
      var w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null, false), n;
      while ((n = w.nextNode())) {
        var t = U.arDigits((n.nodeValue || '').trim());
        if (!U.LINE_DUR.test(t)) continue;
        var m = U.IN_DUR.exec(t); if (!m) continue;
        var secs = U.toSec(m[1], m[2], m[3]); if (secs <= 0 || secs > 86400) continue;
        var r = this._rowOf(n, t);
        if (!U.visible(r.row)) continue;
        if (!r.name || r.name.length < 2) continue;
        if (U.SUMMARY.test(r.name) || U.COUNT_TAIL.test(r.name)) continue;
        var key = r.name + '|' + secs;
        if (store.map[key]) continue;
        store.map[key] = 1;
        store.list.push({ name: r.name.slice(0, 120), secs: secs,
          watched: U.WATCHED.test(r.label), rowEl: r.row });
      }
    },
    // يستنتج الأقسام: ترويسة = عنصر نصّي بلا مدة يسبق مجموعة صفوف داخل نفس الحاوية
    _sectionize: function (doc, lessons) {
      if (!lessons.length) return [{ title: 'الدروس', lessons: lessons }];
      // الحاوية الأصغر التي تضمّ كل صفوف الدروس
      var rowEls = lessons.map(function (l) { return l.rowEl; }).filter(Boolean);
      var container = rowEls[0];
      while (container && container.parentElement) {
        var p = container.parentElement, inside = 0;
        for (var i = 0; i < rowEls.length; i++) if (p.contains(rowEls[i])) inside++;
        if (inside === rowEls.length) { container = p; if (p === doc.body) break; } else break;
      }
      // اجمع عناصر الترويسة (heading / عناصر SECTION-like) داخل الحاوية بالترتيب
      var heads = [];
      try {
        container.querySelectorAll('h1,h2,h3,h4,h5,[role="heading"]').forEach(function (h) {
          var t = U.clean(h.innerText || ''); if (t && t.length < 90 && !U.IN_DUR.test(t) && U.visible(h)) heads.push(h);
        });
      } catch (e) {}
      if (heads.length < 2) return [{ title: pickCourseTitle(doc) ? 'الدروس' : 'الدروس', lessons: lessons }];
      // اربط كل درس بأقرب ترويسة تسبقه في ترتيب المستند
      var pos = function (el) { var r = 0, x = el; while (x) { r++; x = x.previousElementSibling || x.parentElement; } return 0; };
      var order = [];
      heads.forEach(function (h) { order.push({ t: 'H', el: h, title: U.clean(h.innerText) }); });
      lessons.forEach(function (l) { order.push({ t: 'L', el: l.rowEl, lesson: l }); });
      order.sort(function (a, b) {
        return (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
      });
      var sections = [], cur = null;
      order.forEach(function (o) {
        if (o.t === 'H') { cur = { title: o.title, lessons: [] }; sections.push(cur); }
        else { if (!cur) { cur = { title: 'الدروس', lessons: [] }; sections.push(cur); } cur.lessons.push(o.lesson); }
      });
      // إن لم تلتقط الترويسات أي درس، ارجع لقائمة واحدة
      var totalIn = sections.reduce(function (a, s) { return a + s.lessons.length; }, 0);
      if (totalIn < lessons.length * 0.6) return [{ title: 'الدروس', lessons: lessons }];
      return sections.filter(function (s) { return s.lessons.length; });
    },
    canRun: function () { return true; },
    run: async function (ctx) {
      var doc = ctx.doc, win = ctx.win, store = { map: {}, list: [] }, self = this;
      expandAll(doc); await U.sleep(400); expandAll(doc); await U.sleep(300);
      await autoScroll(win, doc, function () { self._collect(doc, store); });
      self._collect(doc, store);
      if (!store.list.length) return null;
      var sections = self._sectionize(doc, store.list);
      sections.forEach(function (s) { s.lessons.forEach(function (l) { delete l.rowEl; }); });
      return buildModel(pickCourseTitle(doc), sections, self.name);
    }
  };

  // ---- 4.3 Heuristic: ملاذ أخير (مسح نصّي واسع) ----
  var Heuristic = {
    name: 'heuristic', trust: 0.4,
    canRun: function () { return true; },
    run: function (ctx) {
      var doc = ctx.doc, w = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, null, false), n,
          lessons = [], seen = {};
      while ((n = w.nextNode())) {
        var t = U.arDigits((n.nodeValue || '').trim());
        if (!U.LINE_DUR.test(t)) continue;
        var m = U.IN_DUR.exec(t); if (!m) continue;
        var secs = U.toSec(m[1], m[2], m[3]); if (secs <= 0 || secs > 86400) continue;
        var el = n.parentElement, label = '', hops = 0;
        while (el && hops < 9) {
          var it = U.clean(el.innerText || '');
          if (it.length > 4 && it.length < 220) label = it;
          if (el.tagName === 'LI' || (el.getAttribute && el.getAttribute('role') === 'listitem')) break;
          el = el.parentElement; hops++;
        }
        var name = label.replace(t, ' ').replace(/\s+/g, ' ').trim().replace(/^[\s\-–—•:|]+|[\s\-–—•:|]+$/g, '');
        if (!name || name.length < 2 || U.SUMMARY.test(name) || U.COUNT_TAIL.test(name)) continue;
        var key = name + '|' + secs; if (seen[key]) continue; seen[key] = 1;
        lessons.push({ name: name.slice(0, 120), secs: secs });
      }
      return lessons.length ? buildModel(pickCourseTitle(doc), [{ title: 'الدروس', lessons: lessons }], this.name) : null;
    }
  };

  // ---- 4.0 Platform Plugin: Appwrite (Blanoia / DeglaVentures) — أعلى ثقة حين ينطبق ----
  // يقرأ الدروس مباشرةً من واجهة التطبيق (secureQuery) فيعطي مدداً دقيقة بالثانية
  // وأقساماً من parentId — أسرع وأدقّ من قراءة DOM. الإعداد يُكتشف تلقائياً.
  var AppwritePlugin = {
    name: 'plugin:appwrite', trust: 0.98,
    _cfg: function () {
      var ep = null, proj = null, db = null;
      try {
        performance.getEntriesByType('resource').forEach(function (e) {
          if (/\/v1\//.test(e.name) && /appwrite/i.test(e.name)) { var m = e.name.match(/^(https?:\/\/[^\/]+)\/v1\//); if (m) ep = ep || (m[1] + '/v1'); }
          var pm = e.name.match(/[?&]project=([A-Za-z0-9]+)/); if (pm) proj = proj || pm[1];
          var dm = e.name.match(/\/databases\/([^\/]+)\//); if (dm) db = db || dm[1];
        });
      } catch (e) {}
      return (ep && proj) ? { ep: ep, proj: proj, db: db || 'dv-academy' } : null;
    },
    _h: function (cfg) { return { 'X-Appwrite-Project': cfg.proj, 'X-Appwrite-Response-Format': '1.6.0', 'content-type': 'application/json' }; },
    _lessons: async function (cfg, courseId) {
      var body = { body: JSON.stringify({ action: 'listLessons', payload: { courseId: courseId, role: 'student' } }), async: false, path: '/', method: 'POST' };
      var r = await fetch(cfg.ep + '/functions/secureQuery/executions', { method: 'POST', credentials: 'include', headers: this._h(cfg), body: JSON.stringify(body) });
      if (!(r.status === 201 || r.status === 200)) return null;
      var j = await r.json(); try { return JSON.parse(j.responseBody || '{}').documents || []; } catch (e) { return null; }
    },
    _sections: function (docs) {
      var byP = {}, top = [];
      docs.forEach(function (d) { if (d.parentId) { (byP[d.parentId] = byP[d.parentId] || []).push(d); } else top.push(d); });
      top.sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
      var secs = [];
      if (top.some(function (d) { return byP[d.$id]; })) {
        top.forEach(function (sec) {
          var kids = (byP[sec.$id] || []).slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0); });
          if (kids.length) secs.push({ title: sec.title || '', lessons: kids.map(function (k) { return { name: k.title || '', secs: k.duration || 0 }; }) });
          else { if (!secs.length) secs.push({ title: 'الدروس', lessons: [] }); secs[secs.length - 1].lessons.push({ name: sec.title || '', secs: sec.duration || 0 }); }
        });
      } else { secs.push({ title: 'الدروس', lessons: top.map(function (d) { return { name: d.title || '', secs: d.duration || 0 }; }) }); }
      return secs;
    },
    _courseId: function () { var m = location.pathname.match(/\/courses?\/([^\/?#]+)/i); return m ? m[1] : null; },
    canRun: function () { return !!(this._cfg() && this._courseId()); },
    run: async function () {
      var cfg = this._cfg(), id = this._courseId(); if (!cfg || !id) return null;
      var docs = await this._lessons(cfg, id); if (!docs || !docs.length) return null;
      return buildModel(pickCourseTitle(document), this._sections(docs), this.name);
    },
    // وضع الأكاديمية: كل كورسات المنصّة عبر الـAPI مباشرةً (بلا إطارات — سريع)
    academy: async function (onStep) {
      var cfg = this._cfg(); if (!cfg) return null;
      var self = this, q = function (o) { return encodeURIComponent(JSON.stringify(o)); };
      var courses = [], cursor = null;
      for (var p = 0; p < 8; p++) {
        var qs = '?queries[0]=' + q({ method: 'limit', values: [100] });
        if (cursor) qs += '&queries[1]=' + q({ method: 'cursorAfter', values: [cursor] });
        var r = await fetch(cfg.ep + '/databases/' + cfg.db + '/collections/courses/documents' + qs, { headers: this._h(cfg), credentials: 'include' });
        if (r.status !== 200) break;
        var j = await r.json(); j.documents.forEach(function (d) { courses.push({ id: d.$id, title: d.title }); });
        if (j.documents.length < 100) break; cursor = j.documents[j.documents.length - 1].$id;
      }
      var out = [], idx = 0, n = courses.length;
      async function worker() {
        while (idx < n) { var c = courses[idx++]; if (onStep) onStep(idx, n);
          try { var docs = await self._lessons(cfg, c.id); if (docs && docs.length) { var mdl = buildModel(c.title, self._sections(docs), self.name); if (mdl.totals.videos) out.push(mdl); } } catch (e) {} }
      }
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      return out;
    }
  };

  var STRATEGIES = [AppwritePlugin, StructuredData, DomPattern, Heuristic];

  /* ======================= 5. درجة الثقة (Confidence) ===================== */
  function scoreModel(model) {
    if (!model || !model.totals.lessons) return 0;
    var t = model.totals;
    var coverage = t.videos / Math.max(1, t.lessons);             // نسبة الدروس ذات مدة
    var sane = 0;
    var allSecs = [];
    model.sections.forEach(function (s) { s.lessons.forEach(function (l) { if (l.secs) allSecs.push(l.secs); }); });
    var bad = allSecs.filter(function (s) { return s < 3 || s > 6 * 3600; }).length;
    sane = allSecs.length ? 1 - bad / allSecs.length : 0;
    var structure = model.sections.length > 1 ? 1 : 0.7;
    var trust = ({ 'structured-data': 0.9, 'dom-pattern': 0.78, 'heuristic': 0.45 })[model.strategy] || 0.5;
    return Math.round((0.30 * structure + 0.30 * coverage + 0.20 * sane + 0.20 * trust) * 100) / 100;
}

  /* ======================= 6. المنسّق (Orchestrator) ===================== */
  function pickCourseTitle(doc) {
    // فضّل عنوان المستند (يزيل لاحقة اسم الموقع بعد آخر فاصل) — عادةً الأنظف
    try {
      var dt = U.clean((doc.title || '').replace(/\s*[|–—\-]\s*[^|–—\-]*$/, ''));
      if (dt.length > 3 && dt.length < 120 && !/dashboard|لوحة التحكم|player|home|الرئيسية/i.test(dt)) return dt;
    } catch (e) {}
    try {
      var hs = doc.querySelectorAll('h1, h2');
      for (var i = 0; i < hs.length; i++) {
        var t = U.clean(hs[i].innerText || '');
        if (t.length > 3 && t.length < 120 && !/سلة|cart|فارغة|empty|dashboard|لوحة/i.test(t)) return t;
      }
    } catch (e) {}
    try { return U.clean((doc.title || '').replace(/\s*[|–—\-].*$/, '')); } catch (e) { return ''; }
  }

  async function analyze(ctx) {
    var results = [];
    for (var i = 0; i < STRATEGIES.length; i++) {
      var strat = STRATEGIES[i];
      try {
        if (!strat.canRun(ctx)) continue;
        var model = await strat.run(ctx);
        if (model && model.totals.lessons) { model.confidence = scoreModel(model); results.push(model); }
      } catch (e) { /* استمر للاستراتيجية التالية */ }
    }
    if (!results.length) return null;
    // اختر الأعلى ثقةً؛ عند التقارب فضّل الأكثر تغطيةً ثم الأكثر دروساً
    results.sort(function (a, b) {
      if (Math.abs(b.confidence - a.confidence) > 0.08) return b.confidence - a.confidence;
      var ca = a.totals.videos / Math.max(1, a.totals.lessons), cb = b.totals.videos / Math.max(1, b.totals.lessons);
      if (Math.abs(cb - ca) > 0.1) return cb - ca;
      return b.totals.videos - a.totals.videos;
    });
    results[0].alternatives = results.slice(1).map(function (r) { return { strategy: r.strategy, lessons: r.totals.lessons, conf: r.confidence }; });
    return results[0];
  }

  /* ======================= 7. اكتشاف روابط الكورسات + الزحف =============== */
  function courseLinks() {
    var out = {}, order = [];
    document.querySelectorAll('a[href]').forEach(function (a) {
      var href = a.getAttribute('href'); if (!href) return;
      var abs; try { abs = new URL(href, location.href); } catch (e) { return; }
      if (abs.host !== location.host) return;
      var mm = abs.pathname.match(/\/(?:courses?|programs?|classes?|tracks?)\/([^\/?#]{3,})/i); if (!mm) return;
      var id = mm[1].toLowerCase();
      if (/^(new|create|all|search|category|categories|catalog|browse|list)$/.test(id)) return;
      // تجاهل رابط الكورس الحالي نفسه
      if (location.pathname.indexOf('/' + mm[1]) >= 0 && abs.pathname === location.pathname) return;
      var full = abs.origin + abs.pathname.replace(/\/$/, '');
      var name = U.clean(a.innerText || '')
        .replace(/\$\s*\d[\d.,]*/g, ' ')
        .replace(/\b(مجاني|مجانا|جديد|عرض التفاصيل|ابدأ الآن|متابعة|استكمال|free|new|view details|enroll(?: now)?|start(?: now)?|continue)\b/ig, ' ')
        .replace(/\s+/g, ' ').trim();
      // فضّل الرابط المؤدّي للمنهج (learn/lessons/watch/content) عند تكرار نفس الكورس
      var prefers = /\/(learn|lessons?|watch|content|curriculum|player)\b/i.test(abs.pathname);
      if (!out[id]) { out[id] = { url: full, name: name, pref: prefers }; order.push(id); }
      else if (prefers && !out[id].pref) { out[id].url = full; out[id].pref = true; if (name) out[id].name = out[id].name || name; }
      else if (!out[id].name && name) out[id].name = name;
    });
    return order.map(function (id) { return { url: out[id].url, name: out[id].name }; });
  }

  // قراءة كورس داخل إطار مخفي (نفس النطاق) — ينتظر استقرار المحتوى ثم يزيله
  async function analyzeInFrame(url) {
    return new Promise(function (resolve) {
      var f = document.createElement('iframe');
      f.style.cssText = 'position:fixed;left:-99999px;top:0;width:1300px;height:2600px;border:0;';
      f.src = url; document.body.appendChild(f);
      var ms = 0, MAX = 22000, loaded = 0, done = false;
      var finish = function () {
        if (done) return; done = true; clearInterval(iv);
        (async function () {
          var model = null;
          try {
            var doc = f.contentDocument, win = f.contentWindow;
            model = await analyze({ doc: doc, win: win });
          } catch (e) {}
          try { f.remove(); } catch (e) {}
          resolve(model);
        })();
      };
      var iv = setInterval(function () {
        ms += 700; var len = 0;
        try { len = (f.contentDocument.body.innerText || '').length; } catch (e) {}
        if (len > 500 && !loaded) loaded = ms;
        if ((loaded && ms - loaded >= 6000) || ms >= MAX) finish();
      }, 700);
    });
  }

  /* ======================= 8. الواجهة والإخراج =========================== */
  function reportText(model) {
    var t = model.totals, lines = [];
    lines.push('الكورس: ' + (model.course.title || '—'));
    lines.push('العدد الإجمالي للفيديوهات: ' + t.videos + (t.lessons !== t.videos ? '  (من ' + t.lessons + ' درساً)' : ''));
    lines.push('المدة الكلية: ' + U.fmt(t.secs) + '   (' + U.human(t.secs) + ')');
    lines.push('عدد الأقسام: ' + t.sections);
    lines.push('الطريقة: ' + model.strategy + '   |   الثقة: ' + Math.round(model.confidence * 100) + '%');
    if (model.warnings && model.warnings.length) lines.push('ملاحظات: ' + model.warnings.join(' · '));
    lines.push('');
    model.sections.forEach(function (s, i) {
      lines.push('▸ ' + (s.title || ('قسم ' + (i + 1))) + '  —  ' + s.videos + ' فيديو  —  ' + U.fmt(s.secs));
      s.lessons.forEach(function (l) {
        lines.push('    • ' + l.name + '\t' + (l.secs ? U.fmt(l.secs) : '—') + (l.watched ? '  ✓' : ''));
      });
    });
    return lines.join('\n');
  }
  function reportCSV(model) {
    var rows = [['﻿القسم', 'رقم', 'الدرس', 'المدة', 'ثوانٍ']];
    model.sections.forEach(function (s, si) {
      s.lessons.forEach(function (l, li) {
        rows.push([(si + 1) + '. ' + (s.title || ''), li + 1, l.name, l.secs ? U.fmt(l.secs) : '', l.secs || 0]);
      });
    });
    return rows.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
  }
  function download(name, text, mime) {
    try {
      var b = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' }), u = URL.createObjectURL(b),
          a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(function () { URL.revokeObjectURL(u); }, 3000);
    } catch (e) {}
  }

  function makeBox() {
    var old = document.getElementById('glpae-box'); if (old) old.remove();
    var box = document.createElement('div'); box.id = 'glpae-box'; box.setAttribute('dir', 'rtl');
    box.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;width:460px;max-height:88vh;overflow:hidden;background:#fff;border:2px solid #1450a0;border-radius:12px;box-shadow:0 10px 40px rgba(0,0,0,.4);font-family:Segoe UI,Tahoma,Arial,sans-serif;color:#222;display:flex;flex-direction:column;';
    document.body.appendChild(box); return box;
  }
  function hbar(text) {
    var h = document.createElement('div');
    h.style.cssText = 'background:#1450a0;color:#fff;padding:12px 14px;font-size:15px;font-weight:bold;display:flex;justify-content:space-between;align-items:center;';
    var s = document.createElement('span'); s.textContent = text; h.appendChild(s);
    var x = document.createElement('span'); x.textContent = '✕'; x.style.cssText = 'cursor:pointer;padding:0 6px;'; x.onclick = function () { h.parentElement.remove(); };
    h.appendChild(x); h._title = s; return h;
  }
  function resultUI(model) {
    var box = makeBox();
    var head = hbar('المدة الكلية: ' + U.fmt(model.totals.secs)); box.appendChild(head);
    var sub = document.createElement('div');
    sub.style.cssText = 'padding:8px 14px;font-size:13px;background:#eef3fb;color:#234;white-space:pre-line;';
    sub.textContent = model.totals.videos + ' فيديو في ' + model.totals.sections + ' قسم  —  ' + U.human(model.totals.secs) +
      '\nالطريقة: ' + model.strategy + ' · الثقة ' + Math.round(model.confidence * 100) + '%';
    box.appendChild(sub);
    var ta = document.createElement('textarea'); ta.value = reportText(model);
    ta.style.cssText = 'flex:1;min-height:240px;margin:10px 14px;font-family:Consolas,monospace;font-size:12px;direction:rtl;text-align:right;white-space:pre;overflow:auto;border:1px solid #ccc;border-radius:6px;padding:8px;';
    box.appendChild(ta);
    var btns = document.createElement('div'); btns.style.cssText = 'padding:0 14px 14px;display:flex;gap:8px;flex-wrap:wrap;';
    var mk = function (label, bg, fn) { var b = document.createElement('button'); b.textContent = label; b.style.cssText = 'flex:1;min-width:120px;padding:10px;font-size:13px;font-weight:bold;cursor:pointer;color:#fff;background:' + bg + ';border:none;border-radius:6px;'; b.onclick = fn; return b; };
    btns.appendChild(mk('📋 نسخ', '#1450a0', function () { ta.select(); try { document.execCommand('copy'); } catch (e) {} if (navigator.clipboard) navigator.clipboard.writeText(ta.value); }));
    btns.appendChild(mk('⬇ CSV', '#0a7d3a', function () { download((model.course.title || 'course').slice(0, 40) + '.csv', reportCSV(model), 'text/csv'); }));
    btns.appendChild(mk('⬇ JSON', '#6b21a8', function () { download((model.course.title || 'course').slice(0, 40) + '.json', JSON.stringify(model, null, 2), 'application/json'); }));
    box.appendChild(btns); return { head: head, sub: sub, ta: ta };
  }

  /* ======================= 9. نقطة الدخول (اللوحة الأولى) ================= */
  var links = courseLinks();
  var panel = makeBox(); panel.style.width = '400px'; panel.style.padding = '16px';
  panel.innerHTML = '<div style="font-weight:bold;font-size:15px;color:#1450a0;margin-bottom:4px;">محرّك تحليل الدورات — v3</div>' +
    '<div style="font-size:12px;color:#789;margin-bottom:10px;">Generic Learning Platform Engine</div>' +
    '<div id="glpae-info" style="font-size:13px;color:#456;margin-bottom:12px;">' + (links.length ? (links.length + ' كورس مكتشف في هذه الصفحة') : 'جاهز لقراءة هذه الصفحة') + '</div>';
  var mkBtn = function (label, bg) { var b = document.createElement('button'); b.textContent = label; b.style.cssText = 'display:block;width:100%;margin:6px 0;padding:11px;font-size:14px;font-weight:bold;cursor:pointer;color:#fff;background:' + bg + ';border:none;border-radius:6px;'; return b; };
  var bThis = mkBtn('📄 قراءة هذه الصفحة', '#1450a0');
  var bCrawl = mkBtn('🔎 كل كورسات المنصّة' + (links.length ? ' (' + links.length + ')' : ''), '#0a7d3a');
  var bClose = mkBtn('إغلاق', '#888');
  panel.appendChild(bThis); if (links.length || AppwritePlugin._cfg()) panel.appendChild(bCrawl); panel.appendChild(bClose);
  bClose.onclick = function () { panel.remove(); };

  bThis.onclick = async function () {
    bThis.textContent = '... جاري التحليل';
    var model = await analyze({ doc: document, win: window });
    if (!model) { document.getElementById('glpae-info').textContent = 'لم يُعثر على مدد في هذه الصفحة. افتح صفحة الكورس/المنهج مباشرةً.'; bThis.textContent = '📄 قراءة هذه الصفحة'; return; }
    resultUI(model);
  };

  bCrawl.onclick = async function () {
    var ui = resultUI(buildModel('', [{ title: '', lessons: [] }], 'crawl'));
    var merged = { course: { title: 'كل الكورسات' }, sections: [], totals: { sections: 0, lessons: 0, videos: 0, secs: 0 }, strategy: 'crawl', confidence: 0, warnings: [] };
    function addModel(name, m) {
      var lessons = [].concat.apply([], m.sections.map(function (s) { return s.lessons; }));
      merged.sections.push({ title: name || m.course.title || 'كورس', lessons: lessons, secs: m.totals.secs, videos: m.totals.videos });
      merged.totals.secs += m.totals.secs; merged.totals.videos += m.totals.videos; merged.totals.lessons += m.totals.lessons;
    }
    var cfg = AppwritePlugin._cfg();
    if (cfg) {
      // مسار سريع: كل الكورسات عبر الـAPI مباشرةً
      var arr = null;
      try { arr = await AppwritePlugin.academy(function (i, n) { ui.head._title.textContent = 'جلب عبر API: ' + i + '/' + n; ui.sub.textContent = 'قراءة كورسات المنصّة مباشرةً...'; }); } catch (e) {}
      (arr || []).forEach(function (m) { addModel(m.course.title, m); });
    } else {
      // مسار عام: زحف كل كورس داخل إطار مخفي
      for (var i = 0; i < links.length; i++) {
        ui.head._title.textContent = 'زحف: ' + (i + 1) + '/' + links.length;
        ui.sub.textContent = 'الكورس ' + (i + 1) + ' من ' + links.length + ':\n' + (links[i].name || links[i].url);
        var m = null;
        try { m = await analyzeInFrame(links[i].url); } catch (e) {}
        if (m && m.totals.videos) addModel(links[i].name, m);
      }
    }
    merged.sections.sort(function (a, b) { return b.secs - a.secs; });
    merged.totals.sections = merged.sections.length;
    if (!merged.sections.length) { ui.head._title.textContent = 'لم يُعثر على مدد'; ui.sub.textContent = 'تعذّر قراءة الكورسات. افتح كورساً و«اقرأ هذه الصفحة».'; return; }
    ui.head._title.textContent = 'المدة الكلية: ' + U.fmt(merged.totals.secs);
    ui.sub.textContent = merged.totals.videos + ' فيديو في ' + merged.sections.length + ' كورس  —  ' + U.human(merged.totals.secs);
    ui.ta.value = reportText(merged);
  };

  // تشغيل تلقائي (عند الحقن من الإضافة): يبدأ التحليل فوراً بلا نقر
  try { if (window.__glpaeAuto) { bThis.click(); } } catch (e) {}

  console.log('%c[GLPAE v3] جاهز — ' + links.length + ' كورس مكتشف', 'color:#1450a0;font-weight:bold');
})();
