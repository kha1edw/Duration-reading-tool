# Course Analyzer — Architecture Design Document

> **الحالة:** مسودة للمراجعة والاعتماد — v2.0 (2026-07-09)
> **الرؤية:** منصة **عامة** لتحليل الكورسات، غير مرتبطة بمنصات محددة، مصممة على مبدأ **Maximum Compatibility**: تستخدم أفضل استراتيجية متاحة لكل منصة ديناميكياً لاستخراج أكبر قدر ممكن من بيانات الكورس وفق صلاحيات المستخدم وما توفره المنصة.
> **قرارات معتمدة مبدئياً:** Local Web App (مرحلة أولى) · Playwright · Plugin-Based Architecture · Adapter Pattern · Persistent Browser Profiles.

---

## 1. المبادئ المعمارية الحاكمة

كل قرار في هذا المستند يخدم أحد هذه المبادئ الخمسة:

| المبدأ | ماذا يعني عملياً |
|---|---|
| **Maximum Compatibility** | لا نفترض تشابه المنصات. المحرك يكتشف قدرات كل منصة ويستخرج ما تسمح به فعلاً. |
| **Progressive Enrichment** | لا "استراتيجية واحدة رابحة". نشغّل استراتيجيات متعددة بالتسلسل، وكل واحدة تملأ الحقول الناقصة، حتى تُشبَع القدرات المكتشفة. |
| **Convention over Code** | كل ما يمكن جعله *بياناً* (توقيعات الكشف، تلميحات الـ endpoints، خرائط الحقول) يُجعل بياناً وليس كوداً — فإضافة منصة تقترب من "ملء استمارة". |
| **Strict Isolation** | Core و UI و Export لا يعرفون أي شيء عن أي منصة. المعرفة الخاصة بالمنصة محصورة في Adapter واحد. |
| **Graceful Degradation** | لا منصة مدعومة؟ Generic Adapter. لا API؟ DOM. لا مدة من المصدر؟ نجرّب سبع طرق أخرى. الفشل الجزئي ينتج بيانات جزئية موسومة، لا انهياراً. |

---

## 2. Tech Stack

| الطبقة | التقنية | المبرر |
|---|---|---|
| اللغة | **TypeScript** (end-to-end) | نوع الـ Normalized Schema يُعرَّف مرة ويشاركه الجميع؛ أي انحراف Adapter يُكشف وقت الـ compile |
| Runtime | **Node.js 20+** | |
| Browser Automation | **Playwright** | Persistent Contexts، اعتراض شبكة مدمج (أساس Network Analyzer)، اختراق Shadow DOM تلقائي، Auto-waiting، CDP |
| Backend | **Fastify + WebSocket (ws)** | REST للأوامر، WS لبث السجل الحي والتقدم والنتائج الجزئية |
| Frontend | **React 18 + Vite + Tailwind + Zustand** | Tree View و Log Console و Capability Matrix مخصصة |
| Validation | **Zod** | التحقق من الـ Normalized Schema + توقيعات وخرائط الـ Adapters |
| Video parsing | **m3u8-parser** + **mpd-parser** | قراءة مدة الفيديو من manifests الـ HLS/DASH |
| Export | **exceljs** · **csv-stringify** (UTF-8 BOM للعربية) · **PDF عبر Playwright** (قالب HTML/RTL بخط عربي مدمج → `page.pdf()`) | أفضل جودة تقرير عربي بدون مكتبات PDF ضعيفة الدعم |
| Packaging | **Local Web App** → غلاف **Electron** اختياري لاحقاً | Tauri لا يستضيف Playwright طبيعياً؛ Electron يضخّم الحزمة. الويب المحلي = كل شيء على جهاز المستخدم، والتغليف لاحقاً بلا تغيير كود |

---

## 3. المعمارية عالية المستوى (Pipeline)

```
                         ┌────────────────────────────────────────────────┐
   URL ─────────────────►│              ORCHESTRATOR (JobManager)          │
                         └───────────────────────┬────────────────────────┘
                                                 │
        ┌────────────────────────────────────────┼───────────────────────────────────┐
        ▼                                         ▼                                   ▼
┌───────────────────┐   ┌──────────────────────────────┐   ┌───────────────────────────────┐
│ Platform Discovery│──►│  SessionManager (Playwright)  │──►│   Smart Network Analyzer      │
│      Engine       │   │  persistent profile + auth    │   │  REST/GraphQL detect + replay │
│ signatures→adapter│   └──────────────────────────────┘   └───────────────────────────────┘
└─────────┬─────────┘                                                     │
          │ chosen Adapter (or Generic)                                   │ observed traffic + auth ctx
          ▼                                                               ▼
┌──────────────────────┐        ┌──────────────────────────────────────────────────────┐
│ Capability Detection │───────►│         Multi-Strategy Extraction Engine             │
│  what CAN be pulled  │  goals │  api ─► graphql ─► hybrid ─► dom ─► navigation        │
└──────────────────────┘        │  PROGRESSIVE ENRICHMENT: each fills missing fields   │
                                └───────────────────────────┬──────────────────────────┘
                                                            │ RawCourse (accumulated)
                                                            ▼
                                        ┌───────────────────────────────────┐
                                        │  Universal Video Metadata Engine  │
                                        │  resolvers: youtube/vimeo/wistia/ │
                                        │  jwplayer/bunny/cf/hls/dash/html5 │
                                        └───────────────────┬───────────────┘
                                                            ▼
                    ┌──────────────────────┐   ┌──────────────────────┐   ┌──────────────────┐
                    │  Normalizer + Zod    │──►│  Extraction Report   │──►│   UI (WS live)   │
                    │  durations, stats    │   │  provenance+quality  │   │ tree/stats/caps  │
                    └──────────────────────┘   └──────────────────────┘   └────────┬─────────┘
                                                                                    ▼
                                                                          ┌──────────────────┐
                                                                          │  Export Engine   │
                                                                          │ json/csv/xlsx/pdf│
                                                                          └──────────────────┘
```

---

## 4. Folder Structure (npm workspaces monorepo)

```
course-analyzer/
├── package.json                      # workspaces: packages/*, apps/*, tools/*
├── tsconfig.base.json
├── .env.example
│
├── packages/
│   ├── core/                         # ❤️ لا يعرف أي منصة إطلاقاً
│   │   └── src/
│   │       ├── types/
│   │       │   ├── course.ts         # NormalizedCourse, Section, Lesson, provenance
│   │       │   ├── raw.ts            # RawCourse (مخرجات الاستراتيجيات قبل التوحيد)
│   │       │   ├── adapter.ts        # PlatformAdapter, PlatformSignature, hints
│   │       │   ├── strategy.ts       # ExtractionStrategy, StrategyResult, Confidence
│   │       │   ├── capability.ts     # Capability, CapabilityMatrix
│   │       │   ├── video.ts          # VideoRef, VideoResolver, ResolvedVideo
│   │       │   └── job.ts            # JobState, JobEvent, ProgressUpdate
│   │       ├── schema/               # Zod schemas (course, signature, mappers)
│   │       ├── discovery/
│   │       │   ├── discovery-engine.ts     # يجمع الأدلة ويسجّل الثقة ويختار Adapter
│   │       │   ├── signature-matcher.ts    # PlatformSignature × Evidence → score
│   │       │   └── evidence-collector.ts   # domain/dom/globals/scripts/headers/cookies
│   │       ├── capabilities/
│   │       │   └── capability-detector.ts  # يدمج قدرات Adapter مع فحص فعلي حي
│   │       ├── strategy/
│   │       │   ├── strategy-engine.ts      # Progressive Enrichment orchestrator + merge
│   │       │   ├── strategies/
│   │       │   │   ├── api.strategy.ts
│   │       │   │   ├── graphql.strategy.ts
│   │       │   │   ├── hybrid.strategy.ts
│   │       │   │   ├── dom.strategy.ts
│   │       │   │   └── navigation.strategy.ts
│   │       │   └── merge.ts                 # دمج نتائج جزئية بأولوية المصدر
│   │       ├── engine/
│   │       │   ├── job-manager.ts           # queue/run/pause/cancel/retry + AbortSignal
│   │       │   ├── event-bus.ts
│   │       │   └── checkpoint.ts            # استئناف بعد كل قسم
│   │       ├── normalize/
│   │       │   ├── normalizer.ts            # RawCourse → NormalizedCourse + stats
│   │       │   └── duration.ts              # "12:35"/"1h5m"/754/أرقام عربية → ثوانٍ
│   │       ├── report/
│   │       │   └── extraction-report.ts     # provenance + completeness/quality score
│   │       ├── export/
│   │       │   ├── exporter.ts              # ExportEngine (Strategy pattern)
│   │       │   ├── json/csv/xlsx exporters
│   │       │   └── pdf/{pdf.exporter.ts, report-template.ts}
│   │       └── utils/                        # retry(backoff+jitter), rate-limiter, logger
│   │
│   ├── browser/                      # طبقة Playwright المشتركة
│   │   └── src/
│   │       ├── session-manager.ts          # profiles + checkAuth + login flow
│   │       ├── network-analyzer.ts         # التقاط/تصنيف REST+GraphQL + فهرسة
│   │       ├── request-replayer.ts         # إعادة استدعاء API بنفس auth/cookies/CSRF
│   │       ├── auth-context.ts             # استخراج Authorization/CSRF/session من الحركة
│   │       ├── page-tools.ts               # scrollToEnd, expandAll, waitForIdle, shadow DOM
│   │       └── browser-pool.ts
│   │
│   ├── video/                        # 🎬 Universal Video Metadata (plugin-based)
│   │   └── src/
│   │       ├── video-engine.ts             # يوجّه VideoRef إلى الـ resolver المناسب
│   │       ├── resolver-registry.ts
│   │       └── resolvers/
│   │           ├── youtube.resolver.ts
│   │           ├── vimeo.resolver.ts
│   │           ├── wistia.resolver.ts
│   │           ├── jwplayer.resolver.ts
│   │           ├── bunny.resolver.ts
│   │           ├── cloudflare-stream.resolver.ts
│   │           ├── hls.resolver.ts         # m3u8 → مجموع مدد الـ segments
│   │           ├── dash.resolver.ts        # mpd → mediaPresentationDuration
│   │           ├── html5.resolver.ts       # <video>.duration / loadedmetadata
│   │           └── oembed.resolver.ts      # fallback عام
│   │
│   └── adapters/                     # 🔌 الإضافات — مجلد لكل منصة + registry
│       └── src/
│           ├── registry.ts                 # AdapterRegistry (تسجيل + أولوية)
│           ├── blanoia/{adapter.ts, mappers.ts, signature.ts}
│           ├── h2academy/{adapter.ts, mappers.ts, signature.ts}
│           ├── families/                   # عائلات منصّات جاهزة (LMS شائعة)
│           │   ├── teachable.adapter.ts
│           │   ├── thinkific.adapter.ts
│           │   ├── kajabi.adapter.ts
│           │   ├── moodle.adapter.ts
│           │   └── learndash.adapter.ts    # WordPress/LearnDash
│           └── generic/generic.adapter.ts  # heuristics فقط — لا معرفة خاصة
│
├── apps/
│   ├── server/                       # Fastify + WS (طبقة رقيقة)
│   └── ui/                           # React (UrlBar, LiveLog, CourseTree,
│                                     #   CapabilityMatrix, StatsFooter, ExportMenu)
│
├── tools/
│   └── adapter-devkit/               # 🛠️ Recorder + Scaffolder لبناء Adapters بسرعة
│       └── src/{record.ts, scaffold.ts, replay-fixture.ts}
│
├── fixtures/                         # HAR + DOM snapshots للاختبار offline (gitignored partly)
├── profiles/                         # جلسات المتصفح المحفوظة (gitignored)
└── exports/
```

**القاعدة الذهبية (لم تتغير):** منصة جديدة = مجلد Adapter + سطر واحد في `registry.ts`. مزوّد فيديو جديد = ملف resolver + سطر في `resolver-registry.ts`. **صفر تعديل** على Core أو UI أو Export.

---

## 5. مكونات النظام ومسؤولياتها

### 5.1 Platform Discovery Engine
اكتشاف نوع المنصة تلقائياً واختيار الـ Adapter الأنسب.

- **EvidenceCollector** يجمع الأدلة بعد فتح الصفحة: الدومين والمسار، عناصر DOM دالّة، متغيرات `window` عامة (مثل `window.__NUXT__`, `window.Kajabi`, `Shopify`), أنماط روابط ملفات JS/CDN، هيدرز الاستجابة، الكوكيز، و`<meta name="generator">`.
- **SignatureMatcher** يقارن أدلة الصفحة بـ `PlatformSignature` المعلَن لكل Adapter، ويعطي **درجة ثقة (0–1)** لكل مطابقة (كل نوع دليل له وزن).
- **DiscoveryEngine** يختار الـ Adapter الأعلى ثقة فوق عتبة معينة؛ وإلا **GenericAdapter**. يبثّ للمستخدم: "تم التعرف على المنصة: Teachable (ثقة 0.92)" أو "منصة غير معروفة — وضع عام".
- التوقيعات **بيانات** — إضافة كشف منصة لا يتطلب كوداً.

### 5.2 Capability Detection System
تحديد ما يمكن استخراجه فعلاً من هذه المنصة *قبل* و*أثناء* الاستخراج.

- يبدأ من `capabilities` المعلنة في الـ Adapter (تخمين مبدئي).
- ثم **فحص حي**: هل يوجد endpoint للتقدّم؟ هل تظهر أيقونات إكمال في DOM؟ هل هناك أقسام Quiz؟ يرفع/يخفض القدرات بناءً على الواقع.
- ينتج **CapabilityMatrix** تُعرض في الواجهة كشبكة واضحة (✅ متاح / ⚠️ جزئي / ❌ غير متوفر) لكل حقل من الـ 21 مطلوباً — فلا نوهم المستخدم أن كل المنصات متطابقة.
- هذه المصفوفة تُحدِّد **أهداف** الـ Strategy Engine: لا نطارد بيانات أعلنت المنصة أنها لا توفرها.

### 5.3 Multi-Strategy Extraction Engine (قلب Maximum Compatibility)
لا يختار استراتيجية واحدة — بل **Progressive Enrichment**:

1. يرتّب الاستراتيجيات حسب (التكلفة، الدقة): `api → graphql → hybrid → dom → navigation`.
2. كل استراتيجية تُسأل `probe(ctx)` فتعيد **درجة ثقة** بقدرتها على الإسهام.
3. تُشغَّل الاستراتيجيات المجدية بالترتيب؛ نتيجة كل واحدة **تُدمج** في `RawCourse` تراكمي — **تملأ الحقول الفارغة فقط** ولا تدوس ما جاء من مصدر أعلى ثقة.
4. بعد كل استراتيجية يُسأل: هل تحققت أهداف الـ CapabilityMatrix؟ إن نعم نتوقف (توفير)، وإلا ننتقل للتالية.

هذا يعني عملياً: منصة تعطي **البنية عبر API** لكن **حالة التقدّم عبر DOM فقط** تُغطّى بالكامل — API يملأ العناوين والمدد، ثم DOM يملأ التقدّم فقط.

الاستراتيجيات:
- **API** — يستهلك JSON التقطه Network Analyzer، أو يستدعي endpoints من `endpointHints` عبر RequestReplayer.
- **GraphQL** — يكتشف عمليات GraphQL، يعيد تنفيذ query بنفس المتغيرات والتوكن.
- **Hybrid** — يمزج API للبنية مع زيارات DOM مستهدفة للنواقص.
- **DOM** — كشط كامل: توسيع الأقسام، scroll/lazy-load، اختراق Shadow DOM.
- **Navigation** — الملاذ الأخير: يتنقّل بين صفحات الدروس واحدة-واحدة (للمنصات التي لا تكشف البنية إلا بالزيارة).

### 5.4 Smart Network Analyzer
- يشترك في `context.on('request'|'response')` ويفهرس كل حركة، مصنّفاً: REST JSON، GraphQL (`/graphql` أو `{query,variables}`)، manifests فيديو (`.m3u8`/`.mpd`)، وصور.
- **AuthContext**: يلتقط `Authorization` headers، CSRF tokens (من الهيدرز أو الـ body)، والكوكيز النشطة من الحركة الحقيقية.
- **RequestReplayer**: يعيد استدعاء أي API **بنفس السياق** (auth + cookies + CSRF) — لجلب صفحات pagination أو تفاصيل درس دون تصفح. هذا مفتاح السرعة وتقليل الطلبات.
- استعلامات للـ Adapter: `waitFor(pattern)`، `find(predicate)`، `allJson()`، `graphqlOps()`.
- **الكوكيز والتوكنات لا تغادر الجهاز إطلاقاً.**

### 5.5 Universal Video Metadata Engine
استخراج مدة/بيانات الفيديو من كل مصدر ممكن، عبر **ResolverRegistry** إضافي مستقل:

- كل `VideoResolver` يعلن `match(ref)` و`resolve(ref, ctx)`. المحرك يجرّب الـ resolvers بالترتيب حتى ينجح أحدها.
- المصادر المدعومة: مدة صريحة من API الأصلي · مزودو التضمين (YouTube/Vimeo/Wistia/JW Player/Bunny/Cloudflare Stream عبر oEmbed أو API العام) · **HLS** (جمع مدد segments من m3u8) · **DASH** (`mediaPresentationDuration` من mpd) · **HTML5** (`video.duration` بعد `loadedmetadata`) · **oEmbed** عام كخيار أخير.
- لأنه سجل منفصل: resolver واحد لـ Vimeo يخدم *كل* منصة تضمّن Vimeo — بلا تكرار.

### 5.6 Normalizer + Extraction Report
- **Normalizer**: `RawCourse → NormalizedCourse`؛ يوحّد المدد إلى ثوانٍ (يفهم `12:35`, `1h 5m`, ثوانٍ خام، أرقاماً عربية)، يحسب مدة كل قسم والإجمالي والمتوسط ونسبة التقدّم (من المكتمل/الإجمالي إن لم تُعطَ)، يرقّم الترتيب، ويمرّر الناتج على Zod.
- **Extraction Report**: لكل حقل **provenance** (من أي استراتيجية/مصدر أتى) و**درجة اكتمال/جودة** إجمالية. تُعرض في الواجهة: "المدد: 96% من API، 4% من HTML5 · التقدّم: غير متوفر على هذه المنصة". شفافية كاملة بدل أرقام مجهولة المصدر.

### 5.7 JobManager + EventBus
- آلة حالات: `queued → running ⇄ paused → completed | failed | cancelled`، مع `AbortSignal` يمرَّر لكل عملية (إيقاف فوري نظيف).
- Checkpoints بعد كل قسم — `retry` يستأنف من آخر قسم ناجح.
- يبثّ أحداثاً موحّدة (§7.6) للواجهة عبر WS.

### 5.8 Export Engine
Strategy pattern: `export(course, report, format)` بصيغ JSON/CSV/XLSX/PDF. الـ PDF عبر قالب HTML/RTL مصمَّم (غلاف بصورة الكورس، مصفوفة القدرات، جداول الأقسام، رسم مدد) ثم `page.pdf()`.

### 5.9 Adapter Dev Kit (`tools/adapter-devkit`)
ما يجعل "دعم منصة جديدة" عملاً بدقائق:
- `record <url>`: يفتح متصفحاً، تتصفّح الكورس، فيلتقط **HAR + DOM snapshots** في `fixtures/`.
- `scaffold <platformId>`: يولّد هيكل Adapter كامل (signature + mappers فارغة + اختبار) من التسجيل، مع اقتراح توقيعات مبدئية.
- `replay-fixture`: يشغّل Adapter ضد fixture محفوظ **بدون شبكة** — تطوير واختبار offline سريع وثابت.

---

## 6. Data Flow & Authentication

```
[UI] URL + Analyze ──POST /api/analyze──► [JobManager] ينشئ Job + AbortSignal
   │
   ├─► [SessionManager] يفتح/يعيد استخدام profile (أو نافذة دخول إن لزم)
   │        └─ auth غير صالح؟ → WS: login_required → نافذة مرئية → كشف النجاح → استئناف
   │
   ├─► [Network Analyzer] يبدأ الالتقاط ◄──────── يعمل طوال المهمة
   │
   ├─► [Discovery Engine] يجمع الأدلة → يختار Adapter (أو Generic) + ثقة
   │
   ├─► [Capability Detector] Adapter caps + فحص حي → CapabilityMatrix (أهداف)
   │
   ├─► [Strategy Engine] Progressive Enrichment:
   │        api → graphql → hybrid → dom → navigation
   │        (كل واحدة تملأ النواقص؛ توقّف عند إشباع الأهداف)  ⟶ RawCourse تراكمي
   │
   ├─► [Video Engine] يحلّ مدد الفيديوهات الناقصة من كل المصادر
   │
   ├─► [Normalizer + Zod] → NormalizedCourse   +   [Extraction Report]
   │
   ├◄── WS طوال الوقت: log / progress / partial_result / capability_update / login_required
   ▼
[UI: Tree + Stats + CapabilityMatrix] ──► [Export Engine] json/csv/xlsx/pdf
```

**المصادقة:** لكل منصة **Persistent Profile** مستقل (`launchPersistentContext('profiles/<platformId>')`). تسجّل الدخول مرة في نافذة مرئية، والأداة تكتشف النجاح عبر `loginSuccessSignal` وتكمل، والجلسة (كوكيز + localStorage + IndexedDB) تُحفظ على القرص فتدوم أسابيع. أثناء التحليل، الـ RequestReplayer يعيد استخدام auth/CSRF المُلتقطة حياً للاستدعاءات الإضافية. **لا شيء من هذا يغادر جهازك.**

**الأداء والاستقرار:** Rate limiting (token bucket لكل نطاق، افتراضي 2 req/s قابل للضبط لكل Adapter) · Exponential backoff + jitter (4 محاولات، على أخطاء الشبكة/5xx فقط) · كاش استجابات داخل المهمة · معالجة قسم-بقسم مع نتائج جزئية (ذاكرة ثابتة، واجهة حية حتى مع مئات الفيديوهات).

---

## 7. Interfaces & Contracts

### 7.1 PlatformAdapter — خفيف ومعظمه إعلاني
المطلوب فقط `id` و`signatures` و`capabilities`؛ الباقي اختياري — المحرك يعمل عاماً بتلميحات الـ Adapter، والـ Adapter يتدخّل فقط عند الحاجة.

```ts
export interface PlatformAdapter {
  readonly id: string;                       // 'teachable'
  readonly displayName: string;
  readonly signatures: PlatformSignature;    // للـ Discovery (بيانات)
  readonly capabilities: DeclaredCapabilities;
  readonly priority?: number;                // لفض تعادل الثقة

  readonly strategyHints?: StrategyHint[];    // ترتيب/تفضيل الاستراتيجيات
  readonly endpointHints?: EndpointHint[];    // قوالب REST/GraphQL معروفة

  checkAuth?(ctx: ExtractionContext): Promise<AuthState>;
  loginSuccessSignal?(): { urlPattern?: RegExp; selector?: string };

  /** الجزء الوحيد الخاص فعلاً: JSON المنصة → RawCourse. */
  mapCourse?(raw: unknown, ctx: ExtractionContext): Promise<Partial<RawCourse>>;

  /** تجاوز كامل إن كان الإعلان غير كافٍ (نادر). */
  extractCourse?(ctx: ExtractionContext, url: string): Promise<RawCourse>;
}
```

### 7.2 PlatformSignature — كشف المنصة كبيانات
```ts
export interface PlatformSignature {
  urlPatterns?: RegExp[];
  domSelectors?: string[];                                   // وجودها دليل
  globalVars?: string[];                                     // window.__NUXT__ ...
  scriptUrlPatterns?: RegExp[];                              // /cdn\.teachable\.com/
  networkPatterns?: RegExp[];                                // روابط طلبات مُلاحَظة
  metaTags?: { name: string; contentPattern: RegExp }[];     // generator ...
  responseHeaders?: { name: string; valuePattern: RegExp }[];
  cookieNames?: string[];
  weights?: Partial<Record<keyof PlatformSignature, number>>; // ضبط الثقة
}
```

### 7.3 ExtractionStrategy — عقد الاستراتيجية الموحّد
```ts
export type Confidence = number; // 0..1

export interface StrategyResult {
  data: Partial<RawCourse>;
  fieldsProvided: string[];      // للـ provenance
  confidence: Confidence;
}

export interface ExtractionStrategy {
  readonly name: 'api' | 'graphql' | 'hybrid' | 'dom' | 'navigation';
  probe(ctx: ExtractionContext, goals: CapabilityMatrix): Promise<Confidence>;
  extract(ctx: ExtractionContext, acc: Partial<RawCourse>): Promise<StrategyResult>;
}
```

### 7.4 VideoResolver — سجل الفيديو الإضافي
```ts
export interface VideoRef {
  provider?: string;             // 'youtube' | 'vimeo' | 'hls' | ...
  embedUrl?: string;
  manifestUrl?: string;          // m3u8 / mpd
  element?: string;              // selector لعنصر <video>
  raw?: unknown;
}
export interface ResolvedVideo {
  durationSec: number | null;
  source: string;                // من أين أتت المدة
  extra?: Record<string, unknown>;
}
export interface VideoResolver {
  readonly id: string;
  match(ref: VideoRef): boolean;
  resolve(ref: VideoRef, ctx: ExtractionContext): Promise<ResolvedVideo | null>;
}
```

### 7.5 القدرات + الـ ExtractionContext
```ts
export type CapabilityLevel = 'available' | 'partial' | 'unavailable' | 'unknown';

export interface DeclaredCapabilities {
  sections: boolean; lessons: boolean; durations: boolean;
  progress: boolean; attachments: boolean; externalLinks: boolean;
  quizzes: boolean; assignments: boolean; instructorInfo: boolean;
  description: boolean; coverImage: boolean;
}
export type CapabilityMatrix = Record<keyof DeclaredCapabilities, CapabilityLevel>;

export interface ExtractionContext {
  page: Page;
  net: NetworkAnalyzer;          // بحث + replay
  video: VideoEngine;
  logger: JobLogger;             // log.info/warn/error → WS مباشرة
  signal: AbortSignal;
  rateLimiter: RateLimiter;
  reportProgress(done: number, total: number, label?: string): void;
  emitPartial(partial: Partial<RawCourse>): void;
}
```

### 7.6 الـ Normalized Schema + Provenance (مخرجات النظام)
```ts
export type LessonStatus = 'completed' | 'in_progress' | 'not_started' | 'unknown';
export type LessonType = 'video' | 'quiz' | 'assignment' | 'article' | 'file' | 'other';

export interface NormalizedLesson {
  id: string; order: number; title: string; type: LessonType;
  durationSec: number | null; status: LessonStatus;
  videoProvider?: string;
  attachments: { name: string; url: string; sizeBytes?: number }[];
  externalLinks: string[];
  metadata: Record<string, unknown>;
}
export interface NormalizedSection {
  id: string; order: number; title: string;
  lessons: NormalizedLesson[];
  totalDurationSec: number; completedCount: number;
}
export interface NormalizedCourse {
  platformId: string; platformConfidence: number;
  sourceUrl: string; extractedAt: string;
  strategiesUsed: string[];
  title: string; instructor: string | null;
  coverImageUrl: string | null; description: string | null;
  sections: NormalizedSection[];
  stats: {
    sectionCount: number; videoCount: number; lessonCount: number;
    totalDurationSec: number; avgVideoDurationSec: number;
    progressPercent: number | null;
    quizCount: number; assignmentCount: number; attachmentCount: number;
  };
  capabilities: CapabilityMatrix;
  metadata: Record<string, unknown>;
}

export interface ExtractionReport {
  completenessScore: number;                       // 0..1
  fieldProvenance: Record<string, string>;         // field → source/strategy
  warnings: string[];
  durationsResolvedBy: Record<string, number>;     // 'api': 96, 'html5': 4
}
```

### 7.7 أحداث المهمة (Server ↔ UI)
```ts
export type JobEvent =
  | { type: 'log'; level: 'info'|'warn'|'error'; message: string; ts: string }
  | { type: 'platform_detected'; platformId: string; confidence: number }
  | { type: 'capability_update'; matrix: CapabilityMatrix }
  | { type: 'progress'; done: number; total: number; label?: string }
  | { type: 'partial_result'; course: Partial<NormalizedCourse> }
  | { type: 'login_required'; platformId: string }
  | { type: 'state'; state: JobState }
  | { type: 'done'; course: NormalizedCourse; report: ExtractionReport }
  | { type: 'error'; message: string; retryable: boolean };
```

---

## 8. إضافة منصة جديدة (إثبات المرونة)

سيناريو "أقل تعديل ممكن"، ثلاث درجات حسب صعوبة المنصة:

1. **منصة من عائلة معروفة (Teachable/Thinkific/Moodle...):** غالباً تعمل فوراً عبر الـ family adapter الموجود؛ أقصى حاجة: إضافة `urlPatterns` لدومينك.
2. **منصة جديدة ذات API واضح:** `record <url>` → `scaffold` → ملء `signature` + `mapCourse` (خريطة الحقول) + سطر في `registry.ts`. لا كود محرك.
3. **منصة عنيدة:** نفس ما سبق + كتابة `extractCourse` مخصص يستخدم أدوات الـ context الجاهزة.

في كل الحالات: **صفر تعديل** على Core / UI / Export / Video Engine.

---

## 9. حدود النطاق (Scope)

- تعمل **فقط عبر جلسة المستخدم المصادَق عليها** على منصات يملك حساباً فيها.
- تستخرج **Metadata فقط** (أسماء، مدد، بنية، تقدّم، مرفقات) — **لا تنزيل فيديوهات ولا تجاوز DRM**.
- Rate limiting مهذّب افتراضياً احتراماً لخوادم المنصات.

---

## 10. خطة التنفيذ (بعد اعتماد التصميم)

1. **Scaffold monorepo** + tsconfig + كل الـ types والـ Zod schemas والعقود (§7).
2. **Browser layer**: SessionManager + NetworkAnalyzer + AuthContext + RequestReplayer + page-tools.
3. **Discovery + Capabilities**: EvidenceCollector + SignatureMatcher + CapabilityDetector.
4. **Strategy Engine**: الاستراتيجيات الخمس + merge + Progressive Enrichment.
5. **Video Engine** + resolvers الأساسية (html5, hls, dash, youtube, vimeo).
6. **Normalizer + Extraction Report + JobManager/events/retry**.
7. **GenericAdapter** (يثبت العقود) ثم family adapters ثم **Blanoia** و **H2Academy** بالهندسة العكسية الفعلية (تتطلب جلسة دخول منك).
8. **Server + UI** كاملة مع البث الحي و CapabilityMatrix.
9. **Export Engine** بالصيغ الأربع.
10. **Adapter Dev Kit** + fixtures + اختبارات + تغليف.
```
