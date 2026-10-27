# أداة حساب المدة الكلية للفيديوهات — Video Duration Calculator
# تقرأ مدة الفيديوهات من خصائص ويندوز + روابط الكورسات (يوتيوب/Udemy/صفحات عامة)

# رابط اختياري: عند تمريره تبدأ الأداة المسح تلقائياً بمجرد فتح النافذة
param([string]$Url = '')

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

# أدوات ويندوز: قارئ الصور المصغرة + الترتيب الطبيعي (مثل مستكشف الملفات)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Drawing;

namespace VideoTool {
    public static class Thumbnailer {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItemImageFactory factory);

        [DllImport("gdi32.dll")]
        static extern bool DeleteObject(IntPtr hObject);

        [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItemImageFactory {
            void GetImage(SIZE size, int flags, out IntPtr phbm);
        }

        [StructLayout(LayoutKind.Sequential)]
        struct SIZE { public int cx; public int cy; public SIZE(int x, int y) { cx = x; cy = y; } }

        public static Bitmap GetThumbnail(string path, int width, int height) {
            Guid iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");
            IShellItemImageFactory factory;
            SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out factory);
            IntPtr hbm;
            factory.GetImage(new SIZE(width, height), 0, out hbm);
            Bitmap bmp = Bitmap.FromHbitmap(hbm);
            DeleteObject(hbm);
            return bmp;
        }
    }

    public class NaturalComparer : System.Collections.Generic.IComparer<string> {
        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
        static extern int StrCmpLogicalW(string a, string b);
        public int Compare(string a, string b) { return StrCmpLogicalW(a, b); }
    }

    public static class Win32 {
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder sb, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder sb, int max);
        [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr hWnd);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);

        public static string ClassOf(IntPtr h) { var sb = new System.Text.StringBuilder(256); GetClassName(h, sb, 256); return sb.ToString(); }
        public static string TitleOf(IntPtr h) { var sb = new System.Text.StringBuilder(512); GetWindowText(h, sb, 512); return sb.ToString(); }

        // كل المتصفحات المبنية على Chromium (كروم، إيدج، Xvast، بريف، أوبرا) + فايرفوكس
        public static bool IsBrowserWindow(IntPtr h) {
            string c = ClassOf(h);
            return c == "Chrome_WidgetWin_1" || c == "MozillaWindowClass";
        }

        public static IntPtr FindTopBrowser() {
            IntPtr h = GetTopWindow(IntPtr.Zero);
            while (h != IntPtr.Zero) {
                if (IsWindowVisible(h) && IsBrowserWindow(h) && TitleOf(h).Length > 0) return h;
                h = GetWindow(h, 2); // GW_HWNDNEXT
            }
            return IntPtr.Zero;
        }

        // كل نوافذ المتصفحات المفتوحة بترتيب الأحدث استخداماً
        public static System.Collections.Generic.List<IntPtr> FindAllBrowsers() {
            var list = new System.Collections.Generic.List<IntPtr>();
            IntPtr h = GetTopWindow(IntPtr.Zero);
            while (h != IntPtr.Zero) {
                if (IsWindowVisible(h) && IsBrowserWindow(h) && TitleOf(h).Length > 0) list.Add(h);
                h = GetWindow(h, 2);
            }
            return list;
        }

        [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, IntPtr extra);
        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }

        // نقرة فأرة حقيقية عند نقطة محددة ثم إعادة المؤشر لمكانه
        public static void ClickAt(int x, int y) {
            POINT old; GetCursorPos(out old);
            SetCursorPos(x, y);
            System.Threading.Thread.Sleep(40);
            mouse_event(0x0002, 0, 0, 0, IntPtr.Zero); // down
            mouse_event(0x0004, 0, 0, 0, IntPtr.Zero); // up
            System.Threading.Thread.Sleep(40);
            SetCursorPos(old.X, old.Y);
        }

        [DllImport("user32.dll", SetLastError = true)]
        static extern bool SystemParametersInfo(uint action, uint param, IntPtr vparam, uint winini);

        // تفعيل/إيقاف علم قارئ الشاشة — يجبر متصفحات Chromium وفايرفوكس على بناء شجرة محتوى الصفحة
        public static void SetScreenReader(bool on) {
            SystemParametersInfo(0x0047, on ? 1u : 0u, IntPtr.Zero, 0x02); // SPI_SETSCREENREADER, SPIF_SENDCHANGE
        }
    }
}
"@

# واجهة إمكانية الوصول في ويندوز (UI Automation) — لقراءة محتوى صفحات المتصفح والتفاعل معها
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$script:Shell = New-Object -ComObject Shell.Application
$script:VideoExtensions = @('.mp4','.mkv','.avi','.mov','.wmv','.flv','.webm','.m4v','.mpg','.mpeg','.3gp','.3g2','.ts','.m2ts','.mts','.vob','.ogv','.divx','.rmvb','.asf','.f4v')
$script:AddedPaths = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$script:SuspendEvents = $false
$script:NaturalComparer = New-Object VideoTool.NaturalComparer
$script:SettingsFile = Join-Path $PSScriptRoot 'settings.txt'

$THUMB_W = 80
$THUMB_H = 45

# ================= اللغات =================
$script:Strings = @{
    ar = @{
        Title       = 'حاسبة مدة الفيديوهات'
        AddFolder   = 'إضافة مجلد'
        AddFiles    = 'إضافة فيديوهات'
        IncludeSub  = 'تضمين المجلدات الفرعية'
        RemoveSel   = 'حذف المحدد (Delete)'
        ClearAll    = 'مسح الكل'
        ThemeTip    = 'تبديل الوضع الليلي / النهاري'
        LangBtn     = 'English'
        PasteLabel  = 'الصق مسار مجلد أو رابط كورس هنا:'
        AddPath     = 'إضافة'
        PasteList   = 'لصق قائمة مدد 📋'
        PastedLabel = 'قائمة ملصقة من المتصفح'
        CaptureNone = 'لم يُعثر على مدد في صفحة المتصفح — تأكد أن قائمة الدروس ظاهرة في الصفحة'
        CaptureDone = 'تمت قراءة {0} مدة من صفحة المتصفح'
        StageFind   = 'البحث عن نافذة الصفحة في متصفحاتك...'
        StageFocus  = 'تنشيط نافذة المتصفح...'
        StageAttach = 'الاتصال بمحتوى الصفحة...'
        StageExpand = 'فتح الأقسام: {0} من {1}...'
        StageScroll = 'تمرير الصفحة لتحميل كامل المحتوى...'
        StageExtract = 'استخراج البيانات من الصفحة...'
        StageParse  = 'تحليل أسماء الفيديوهات ومددها...'
        StageDone   = 'اكتمل ✓'
        ProgSections = 'الأقسام: {0}/{1}'
        ProgVideos  = 'الفيديوهات: {0}'
        ProgEta     = 'الوقت المتبقي: ~{0} ث'
        ErrNoWindow = 'لم أجد نافذة متصفح مفتوحة على هذا الرابط — افتح صفحة الكورس في متصفحك أولاً ثم أعد المحاولة'
        ErrNoDoc    = 'تعذر الاتصال بمحتوى الصفحة — أعد المحاولة بعد اكتمال تحميلها'
        ErrProtected = 'الصفحة مفتوحة في متصفح محمي (Xvast) يمنع القراءة الخارجية لحماية المحتوى. افتح صفحة قائمة الدروس في متصفح عادي (Chrome/Edge) وأنت مسجّل الدخول، ثم أعد نسخ الرابط'
        ColNum      = '#'
        ColName     = 'اسم الملف'
        ColDur      = 'المدة'
        ColSize     = 'الحجم'
        ColFolder   = 'المجلد / القسم'
        TotalPrefix = 'المدة الكلية'
        Ready       = 'جاهز'
        Added       = 'تمت إضافة {0} عنصر'
        Reading     = 'جاري القراءة {0}/{1}: {2}'
        NoNew       = 'لا توجد عناصر جديدة (مضافة مسبقاً أو لا توجد فيديوهات)'
        NotFound    = 'المسار غير موجود: {0}'
        Unknown     = 'غير معروفة'
        StatsCount  = 'عدد الفيديوهات: {0}'
        StatsExcl   = 'مستثناة من الحسبة: {0}'
        StatsUnk    = '{0} عنصر لم تُقرأ مدته (غير محسوب)'
        StatsHint   = 'أزل علامة ✓ عن أي فيديو لاستثنائه من الحسبة'
        EmptyHint   = 'اسحب مجلدات أو ملفات هنا، أو انسخ رابط الكورس من متصفحك وستقرأه الأداة تلقائياً'
        DlgFolder   = 'اختر مجلد الفيديوهات'
        DlgFiles    = 'اختر ملفات الفيديو'
        FilterVid   = 'ملفات الفيديو'
        FilterAll   = 'كل الملفات'
        WebLoading  = 'جاري تحميل الصفحة... قد يستغرق ذلك لحظات'
        WebThumbs   = 'جاري تحميل صور الأغلفة {0}/{1}...'
        WebNoVideos = 'لم يُعثر على فيديوهات في هذا الرابط (قد يتطلب الموقع تسجيل الدخول)'
        WebError    = 'تعذر فتح الرابط: {0}'
        WebFirst100 = 'ملاحظة: قائمة التشغيل طويلة — تم جلب أول 100 فيديو فقط'
        WebEstimate = 'النتيجة تقدير تقريبي من محتوى الصفحة — {0} مدة معثور عليها'
        WebClip     = 'مقطع'
        UnitDay     = 'يوم'
        UnitHour    = 'ساعة'
        UnitMin     = 'دقيقة'
        UnitSec     = 'ثانية'
        JoinWord    = ' و '
        StageWait   = 'انتظار اكتمال تحميل المحتوى...'
        StageRetry  = 'قراءة الصفحة بطريقة بديلة (نسخ المحتوى)...'
        StageCourse = 'الدخول إلى الكورس {0} من {1} المكتشفة في الصفحة...'
        StageBack   = 'العودة بالمتصفح إلى صفحتك الأصلية...'
        ProgCourses = 'الكورسات: {0}/{1}'
        CaptureNoneIndex = 'لا توجد مدد دروس في هذه الصفحة. هذه الصفحة تبدو صفحة رئيسية/لوحة تحكم — افتح كورساً محدداً (صفحة محتوى الدورة) ثم الصق رابطه هنا'
        ErrCoursesNoRead = 'وجدت {0} كورساً في الصفحة لكن تعذّر قراءة دروسها. افتح الكورس المطلوب في نفس المتصفح ثم الصق رابط صفحة محتوى الدورة مباشرةً'
        ErrNavBlocked = 'تعذّر على الأداة التنقّل داخل متصفحك تلقائياً (منع Windows تبديل النافذة). افتح صفحة محتوى الدورة يدوياً ثم الصق رابطها هنا'
        SecNone     = 'بدون قسم'
        RptBtn      = 'تقرير'
        RptTitle    = 'التقرير الإحصائي للكورس'
        RptVideos   = 'العدد الإجمالي للفيديوهات: {0}'
        RptDur      = 'المدة الكلية: {0}   ({1})'
        RptSecs     = 'عدد الأقسام: {0}'
        RptAvg      = 'متوسط مدة الفيديو: {0}'
        RptLongest  = 'أطول فيديو: {0}  ({1})'
        RptShortest = 'أقصر فيديو: {0}  ({1})'
        RptWatched  = 'المكتمل/المُشاهَد: {0} من {1}'
        RptPerSec   = 'توزيع الفيديوهات على الأقسام:'
        RptSecLine  = '{0}: {1} فيديو — {2}'
        RptCopy     = 'نسخ التقرير'
        RptCopied   = 'تم نسخ التقرير ✓'
        RptClose    = 'إغلاق'
        RptNoData   = 'لا توجد عناصر ذات مدد معروفة لإعداد تقرير'
    }
    en = @{
        Title       = 'Video Duration Calculator'
        AddFolder   = 'Add Folder'
        AddFiles    = 'Add Videos'
        IncludeSub  = 'Include subfolders'
        RemoveSel   = 'Remove selected (Del)'
        ClearAll    = 'Clear all'
        ThemeTip    = 'Toggle dark / light mode'
        LangBtn     = 'العربية'
        PasteLabel  = 'Paste a folder path or course URL here:'
        AddPath     = 'Add'
        PasteList   = 'Paste duration list 📋'
        PastedLabel = 'Pasted from browser'
        CaptureNone = 'No durations found on the browser page — make sure the lesson list is visible on the page'
        CaptureDone = 'Read {0} durations from the browser page'
        StageFind   = 'Finding the page window in your browsers...'
        StageFocus  = 'Activating the browser window...'
        StageAttach = 'Attaching to the page content...'
        StageExpand = 'Expanding sections: {0} of {1}...'
        StageScroll = 'Scrolling to load all content...'
        StageExtract = 'Extracting data from the page...'
        StageParse  = 'Parsing video names and durations...'
        StageDone   = 'Done ✓'
        ProgSections = 'Sections: {0}/{1}'
        ProgVideos  = 'Videos: {0}'
        ProgEta     = 'Time left: ~{0}s'
        ErrNoWindow = "Couldn't find an open browser window with this link — open the course page in your browser first, then try again"
        ErrNoDoc    = 'Could not attach to the page content — try again once it finishes loading'
        ErrProtected = 'The page is open in a protected browser (Xvast) that blocks external reading to protect content. Open the lesson-list page in a normal browser (Chrome/Edge) while logged in, then copy the URL again'
        ColNum      = '#'
        ColName     = 'File name'
        ColDur      = 'Duration'
        ColSize     = 'Size'
        ColFolder   = 'Folder / Section'
        TotalPrefix = 'Total duration'
        Ready       = 'Ready'
        Added       = 'Added {0} item(s)'
        Reading     = 'Reading {0}/{1}: {2}'
        NoNew       = 'Nothing new to add (already added or no videos found)'
        NotFound    = 'Path not found: {0}'
        Unknown     = 'Unknown'
        StatsCount  = 'Videos: {0}'
        StatsExcl   = 'Excluded: {0}'
        StatsUnk    = '{0} item(s) with unreadable duration (not counted)'
        StatsHint   = 'Uncheck ✓ any video to exclude it from the total'
        EmptyHint   = 'Drag folders or files here, or copy a course URL in your browser and the tool will read it automatically'
        DlgFolder   = 'Choose the videos folder'
        DlgFiles    = 'Choose video files'
        FilterVid   = 'Video files'
        FilterAll   = 'All files'
        WebLoading  = 'Loading page... this may take a moment'
        WebThumbs   = 'Downloading thumbnails {0}/{1}...'
        WebNoVideos = 'No videos found at this link (the site may require login)'
        WebError    = 'Could not open the link: {0}'
        WebFirst100 = 'Note: long playlist — only the first 100 videos were fetched'
        WebEstimate = 'Approximate estimate from page content — {0} durations found'
        WebClip     = 'Clip'
        UnitDay     = 'day'
        UnitHour    = 'hour'
        UnitMin     = 'minute'
        UnitSec     = 'second'
        JoinWord    = ', '
        StageWait   = 'Waiting for the page content to finish loading...'
        StageRetry  = 'Reading the page an alternative way (copying content)...'
        StageCourse = 'Opening course {0} of {1} found on the page...'
        StageBack   = 'Returning your browser to the original page...'
        ProgCourses = 'Courses: {0}/{1}'
        CaptureNoneIndex = 'No lesson durations on this page. It looks like a home/dashboard page — open a specific course (its content page), then paste that link here'
        ErrCoursesNoRead = 'Found {0} course(s) on the page but could not read their lessons. Open the course you want in the same browser, then paste its course-content URL directly'
        ErrNavBlocked = 'The tool could not navigate inside your browser automatically (Windows blocked window switching). Open the course content page manually, then paste its link here'
        SecNone     = 'No section'
        RptBtn      = 'Report'
        RptTitle    = 'Course statistics report'
        RptVideos   = 'Total videos: {0}'
        RptDur      = 'Total duration: {0}   ({1})'
        RptSecs     = 'Sections: {0}'
        RptAvg      = 'Average video duration: {0}'
        RptLongest  = 'Longest video: {0}  ({1})'
        RptShortest = 'Shortest video: {0}  ({1})'
        RptWatched  = 'Completed/watched: {0} of {1}'
        RptPerSec   = 'Videos per section:'
        RptSecLine  = '{0}: {1} video(s) — {2}'
        RptCopy     = 'Copy report'
        RptCopied   = 'Report copied ✓'
        RptClose    = 'Close'
        RptNoData   = 'No items with known durations to report on'
    }
}

$script:Lang = 'ar'
$script:ThemeName = 'light'
if (Test-Path $script:SettingsFile) {
    $lines = @(Get-Content $script:SettingsFile -ErrorAction SilentlyContinue)
    if ($lines.Count -ge 1 -and $lines[0] -eq 'en') { $script:Lang = 'en' }
    if ($lines.Count -ge 2 -and $lines[1] -eq 'dark') { $script:ThemeName = 'dark' }
}
$script:L = $script:Strings[$script:Lang]

# ================= نظام الثيم (الإضاءة الصباحية / الليلية) =================
# رموز لونية دلالية (Semantic tokens) لكل ثيم — مبنية وفق مبادئ UI/UX Pro Max:
# الوضع الداكن يستخدم درجات مائلة للرمادي المزرقّ (لا أسود صافٍ) وتباين نص ≥ 4.5:1
function _rgb([int]$r, [int]$g, [int]$b) { return [System.Drawing.Color]::FromArgb($r, $g, $b) }

$script:Themes = @{
    light = @{
        Window        = (_rgb 244 246 251)   # خلفية النافذة
        Surface       = (_rgb 255 255 255)   # سطح القائمة الرئيسي
        Bar           = (_rgb 237 241 248)   # الأشرطة العلوية/السفلية
        StatusBar     = (_rgb 228 233 242)
        HeaderBg      = (_rgb 231 237 246)   # ترويسة أعمدة الجدول
        TextPrimary   = (_rgb 26 34 51)
        TextSecondary = (_rgb 91 100 114)
        TextMuted     = (_rgb 140 148 160)
        Accent        = (_rgb 37 99 235)     # اللون الأساسي (أزرق)
        AccentHover   = (_rgb 29 78 216)
        AccentText    = (_rgb 255 255 255)
        BtnSurface    = (_rgb 255 255 255)   # أزرار ثانوية
        BtnHover      = (_rgb 231 238 249)
        BtnBorder     = (_rgb 205 213 226)
        Border        = (_rgb 214 221 232)
        Total         = (_rgb 30 80 160)     # لون المدة الكلية
        Grid          = (_rgb 228 233 242)
        Progress      = (_rgb 252 250 240)
        ProgressText  = (_rgb 120 85 20)
        Placeholder   = (_rgb 222 227 235)
        ItemDim       = (_rgb 170 176 186)   # عنصر غير مؤشَّر (مشطوب)
        ItemUnknown   = (_rgb 150 156 166)
        ThemeIcon     = [string][char]0x263D   # ☽ قمر (أحادي اللون) → اضغط للانتقال للوضع الداكن
    }
    dark = @{
        Window        = (_rgb 15 20 28)
        Surface       = (_rgb 26 33 48)
        Bar           = (_rgb 22 28 40)
        StatusBar     = (_rgb 18 23 33)
        HeaderBg      = (_rgb 32 40 56)
        TextPrimary   = (_rgb 232 236 244)
        TextSecondary = (_rgb 156 166 180)
        TextMuted     = (_rgb 110 120 135)
        Accent        = (_rgb 59 130 246)
        AccentHover   = (_rgb 96 165 250)
        AccentText    = (_rgb 255 255 255)
        BtnSurface    = (_rgb 38 47 65)
        BtnHover      = (_rgb 50 62 84)
        BtnBorder     = (_rgb 55 67 90)
        Border        = (_rgb 42 52 70)
        Total         = (_rgb 130 178 255)
        Grid          = (_rgb 38 47 64)
        Progress      = (_rgb 40 35 20)
        ProgressText  = (_rgb 232 200 120)
        Placeholder   = (_rgb 40 48 64)
        ItemDim       = (_rgb 96 106 122)
        ItemUnknown   = (_rgb 120 130 145)
        ThemeIcon     = [string][char]0x2600   # ☀ شمس (أحادي اللون) → اضغط للانتقال للوضع الفاتح
    }
}
$script:Theme = $script:Themes[$script:ThemeName]

# ================= دوال مساعدة =================
function Get-VideoDuration([string]$FilePath) {
    try {
        $dir  = [System.IO.Path]::GetDirectoryName($FilePath)
        $name = [System.IO.Path]::GetFileName($FilePath)
        $folder = $script:Shell.Namespace($dir)
        if (-not $folder) { return $null }
        $item = $folder.ParseName($name)
        if (-not $item) { return $null }
        $raw = $item.ExtendedProperty('System.Media.Duration')  # وحدات 100 نانوثانية
        if ($raw -and [long]$raw -gt 0) { return [TimeSpan]::FromTicks([long]$raw) }
        return $null
    } catch { return $null }
}

function Format-Duration([TimeSpan]$ts) {
    if ($ts.TotalHours -ge 1) {
        return ('{0}:{1:mm}:{1:ss}' -f [int][Math]::Floor($ts.TotalHours), $ts)
    }
    return ('{0:mm}:{0:ss}' -f $ts)
}

function Format-Size([long]$bytes) {
    if ($bytes -ge 1GB) { return ('{0:N2} GB' -f ($bytes / 1GB)) }
    if ($bytes -ge 1MB) { return ('{0:N1} MB' -f ($bytes / 1MB)) }
    return ('{0:N0} KB' -f ($bytes / 1KB))
}

# جمع الفيديوهات بترتيب مستكشف الملفات (ترتيب رقمي طبيعي: 2 قبل 10)
function Collect-Videos([string]$dir, [bool]$recurse, $list) {
    $files = $null
    try { $files = [System.IO.Directory]::GetFiles($dir) } catch { return }
    $vids = New-Object System.Collections.Generic.List[string]
    foreach ($f in $files) {
        if ($script:VideoExtensions -contains [System.IO.Path]::GetExtension($f).ToLower()) { $vids.Add($f) }
    }
    $vids.Sort($script:NaturalComparer)
    foreach ($v in $vids) { $list.Add($v) }
    if ($recurse) {
        $dirs = $null
        try { $dirs = [System.Collections.Generic.List[string]]::new([string[]][System.IO.Directory]::GetDirectories($dir)) } catch { return }
        $dirs.Sort($script:NaturalComparer)
        foreach ($d in $dirs) { Collect-Videos $d $recurse $list }
    }
}

# اسم مكان الفيديو بشكل مبسّط: اسم المجلد الرئيسي ثم المجلدات الفرعية
function Get-DisplayDir([string]$file, [string]$root) {
    $dir = [System.IO.Path]::GetDirectoryName($file)
    if ($root) {
        $base = [System.IO.Path]::GetDirectoryName($root.TrimEnd('\'))
        if ($base -and $dir.Length -gt $base.Length) {
            $rel = $dir.Substring($base.Length).Trim('\')
            return (($rel -split '\\') -join '  ◀  ')
        }
    }
    $name = [System.IO.Path]::GetFileName($dir)
    if ($name) { return $name }
    return $dir
}

# ================= دوال الويب =================
function Invoke-Http([string]$url) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $resp = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 40 `
        -UserAgent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36' `
        -Headers @{ 'Accept-Language' = 'en-US,en;q=0.9,ar;q=0.8'; 'Cookie' = 'CONSENT=YES+1' }
    return $resp.Content
}

function ConvertFrom-JsonEscaped([string]$s) {
    try { return (ConvertFrom-Json ('["' + $s + '"]'))[0] } catch {
        return ($s -replace '\\u0026','&' -replace '\\"','"' -replace '\\/','/' -replace '\\\\','\')
    }
}

function Get-WebImage([string]$url) {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $resp = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 10
        $ms = New-Object System.IO.MemoryStream(, [byte[]]$resp.Content)
        $img = [System.Drawing.Image]::FromStream($ms)
        $bmp = New-Object System.Drawing.Bitmap($THUMB_W, $THUMB_H)
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.InterpolationMode = 'HighQualityBicubic'
        $g.DrawImage($img, 0, 0, $THUMB_W, $THUMB_H)
        $g.Dispose(); $img.Dispose(); $ms.Dispose()
        return $bmp
    } catch { return $null }
}

function ConvertTo-Seconds([string]$timeText) {
    # "1:02:34" أو "02:34" → ثواني
    $p = $timeText.Trim() -split ':'
    try {
        if ($p.Count -eq 3) { return ([int]$p[0]) * 3600 + ([int]$p[1]) * 60 + [int]$p[2] }
        if ($p.Count -eq 2) { return ([int]$p[0]) * 60 + [int]$p[1] }
    } catch { }
    return 0
}

# --- يوتيوب: طلب POST لواجهة يوتيوب الداخلية (نفس ما يستخدمه الموقع) ---
function Invoke-YouTubeApi([string]$apiKey, [string]$body) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    [Net.ServicePointManager]::Expect100Continue = $false
    $req = [System.Net.HttpWebRequest]::Create('https://www.youtube.com/youtubei/v1/browse?key=' + $apiKey)
    $req.Method = 'POST'
    $req.ContentType = 'application/json'
    $req.UserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    $req.Timeout = 25000
    $req.ReadWriteTimeout = 25000
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
    $req.ContentLength = $bytes.Length
    $rs = $req.GetRequestStream(); $rs.Write($bytes, 0, $bytes.Length); $rs.Close()
    $resp = $req.GetResponse()
    $sr = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
    $out = $sr.ReadToEnd(); $sr.Close(); $resp.Close()
    return $out
}

# استخراج فيديوهات يوتيوب من نص JSON/HTML — يدعم البنية الجديدة (lockupViewModel) والقديمة (playlistVideoRenderer)
function Parse-YouTubeItems([string]$content, [string]$listId, [string]$plTitle, $entries) {
    # البنية الجديدة
    $chunks = [regex]::Split($content, '"lockupViewModel"\s*:\s*\{')
    for ($c = 1; $c -lt $chunks.Count; $c++) {
        $chunk = $chunks[$c]
        $mCid = [regex]::Match($chunk, '"contentId"\s*:\s*"([^"]{5,20})"')
        if (-not $mCid.Success) { continue }
        $vid = $mCid.Groups[1].Value
        $secs = 0
        $bIdx = $chunk.IndexOf('"thumbnailBadgeViewModel"')
        if ($bIdx -ge 0) {
            $win = $chunk.Substring($bIdx, [Math]::Min(400, $chunk.Length - $bIdx))
            $mB = [regex]::Match($win, '"text"\s*:\s*"([\d:]+)"')
            if ($mB.Success) { $secs = ConvertTo-Seconds $mB.Groups[1].Value }
        }
        $name = $vid
        $tIdx = $chunk.IndexOf('"lockupMetadataViewModel"')
        if ($tIdx -ge 0) {
            $win = $chunk.Substring($tIdx, [Math]::Min(1200, $chunk.Length - $tIdx))
            $mT = [regex]::Match($win, '"content"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"')
            if ($mT.Success) { $name = ConvertFrom-JsonEscaped $mT.Groups[1].Value }
        }
        if ($secs -le 0 -and $name -eq $vid) { continue }   # ليس عنصر فيديو حقيقي
        $ticks = [long]-1
        if ($secs -gt 0) { $ticks = ([TimeSpan]::FromSeconds($secs)).Ticks }
        $entries.Add(@{
            Key = 'yt:' + $listId + ':' + $vid
            Name = $name
            Ticks = $ticks
            SizeText = '—'
            Display = $plTitle
            Tooltip = 'https://www.youtube.com/watch?v=' + $vid
            ThumbUrl = 'https://i.ytimg.com/vi/' + $vid + '/mqdefault.jpg'
        })
    }
    # البنية القديمة (احتياط)
    $chunks = [regex]::Split($content, '"playlistVideoRenderer"\s*:\s*\{')
    for ($c = 1; $c -lt $chunks.Count; $c++) {
        $chunk = $chunks[$c]
        if ($chunk.Length -gt 20000) { $chunk = $chunk.Substring(0, 20000) }
        $mId  = [regex]::Match($chunk, '"videoId"\s*:\s*"([^"]+)"')
        $mLen = [regex]::Match($chunk, '"lengthSeconds"\s*:\s*"(\d+)"')
        $mTit = [regex]::Match($chunk, '"title"\s*:\s*\{\s*"runs"\s*:\s*\[\s*\{\s*"text"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"')
        if (-not $mId.Success) { continue }
        $vid = $mId.Groups[1].Value
        $name = $vid
        if ($mTit.Success) { $name = ConvertFrom-JsonEscaped $mTit.Groups[1].Value }
        $ticks = [long]-1
        if ($mLen.Success -and [int]$mLen.Groups[1].Value -gt 0) { $ticks = ([TimeSpan]::FromSeconds([int]$mLen.Groups[1].Value)).Ticks }
        $entries.Add(@{
            Key = 'yt:' + $listId + ':' + $vid
            Name = $name
            Ticks = $ticks
            SizeText = '—'
            Display = $plTitle
            Tooltip = 'https://www.youtube.com/watch?v=' + $vid
            ThumbUrl = 'https://i.ytimg.com/vi/' + $vid + '/mqdefault.jpg'
        })
    }
}

# --- يوتيوب: قائمة تشغيل كاملة (مع متابعة الصفحات) ---
function Get-YouTubePlaylist([string]$listId) {
    $html = Invoke-Http ("https://www.youtube.com/playlist?list=" + $listId)
    $plTitle = 'YouTube Playlist'
    $mt = [regex]::Match($html, '"playlistMetadataRenderer"\s*:\s*\{\s*"title"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"')
    if (-not $mt.Success) { $mt = [regex]::Match($html, '<title>([^<]*)</title>') }
    if ($mt.Success) { $plTitle = (ConvertFrom-JsonEscaped $mt.Groups[1].Value) -replace ' - YouTube$','' }

    $entries = New-Object System.Collections.Generic.List[object]
    Parse-YouTubeItems $html $listId $plTitle $entries

    # متابعة بقية الصفحات عبر واجهة يوتيوب الداخلية
    $mKey = [regex]::Match($html, '"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"')
    $mVer = [regex]::Match($html, '"INNERTUBE_CONTEXT_CLIENT_VERSION"\s*:\s*"([^"]+)"')
    $mTok = [regex]::Match($html, '"continuationCommand"\s*:\s*\{\s*"token"\s*:\s*"([^"]+)"')
    if ($mKey.Success -and $mVer.Success -and $mTok.Success) {
        $seen = New-Object 'System.Collections.Generic.HashSet[string]'
        $token = $mTok.Groups[1].Value
        $pages = 0
        while ($token -and $pages -lt 60) {
            if (-not $seen.Add($token)) { break }
            $pages++
            Set-Status ($script:L.WebLoading + '  (' + $entries.Count + ')')
            DoEvents
            $body = '{"context":{"client":{"clientName":"WEB","clientVersion":"' + $mVer.Groups[1].Value + '","hl":"en"}},"continuation":"' + $token + '"}'
            $json = $null
            try { $json = Invoke-YouTubeApi $mKey.Groups[1].Value $body } catch { break }
            if (-not $json) { break }
            Parse-YouTubeItems $json $listId $plTitle $entries
            $mNext = [regex]::Match($json, '"continuationCommand"\s*:\s*\{\s*"token"\s*:\s*"([^"]+)"')
            $token = $null
            if ($mNext.Success) { $token = $mNext.Groups[1].Value }
        }
    }
    return $entries
}

# --- يوتيوب: فيديو واحد ---
function Get-YouTubeVideo([string]$url) {
    $html = Invoke-Http $url
    $idx = $html.IndexOf('"videoDetails":')
    if ($idx -lt 0) { return @() }
    $chunk = $html.Substring($idx, [Math]::Min(6000, $html.Length - $idx))
    $mId  = [regex]::Match($chunk, '"videoId":"([^"]+)"')
    $mTit = [regex]::Match($chunk, '"title":"((?:[^"\\]|\\.)*)"')
    $mLen = [regex]::Match($chunk, '"lengthSeconds":"(\d+)"')
    if (-not $mId.Success) { return @() }
    $vid = $mId.Groups[1].Value
    $name = $vid
    if ($mTit.Success) { $name = ConvertFrom-JsonEscaped $mTit.Groups[1].Value }
    $ticks = [long]-1
    if ($mLen.Success -and [int]$mLen.Groups[1].Value -gt 0) { $ticks = ([TimeSpan]::FromSeconds([int]$mLen.Groups[1].Value)).Ticks }
    return @(@{
        Key = 'yt:video:' + $vid
        Name = $name
        Ticks = $ticks
        SizeText = '—'
        Display = 'YouTube'
        Tooltip = 'https://www.youtube.com/watch?v=' + $vid
        ThumbUrl = 'https://i.ytimg.com/vi/' + $vid + '/mqdefault.jpg'
    })
}

# --- Udemy: منهاج الكورس عبر الواجهة العامة ---
function Get-UdemyCourse([string]$url) {
    $html = Invoke-Http $url
    $mId = [regex]::Match($html, 'data-clp-course-id="(\d+)"')
    if (-not $mId.Success) { $mId = [regex]::Match($html, '"course_id":(\d+)') }
    if (-not $mId.Success) { return @() }
    $courseId = $mId.Groups[1].Value
    $mTitle = [regex]::Match($html, '<title>([^<]*)</title>')
    $courseTitle = 'Udemy'
    if ($mTitle.Success) { $courseTitle = [System.Net.WebUtility]::HtmlDecode($mTitle.Groups[1].Value) -replace ' \| Udemy$','' }

    $api = "https://www.udemy.com/api-2.0/course-landing-components/?course_id=$courseId&components=curriculum_context"
    $json = Invoke-Http $api | ConvertFrom-Json
    $entries = New-Object System.Collections.Generic.List[object]
    $n = 0
    foreach ($section in $json.curriculum_context.data.sections) {
        foreach ($it in $section.items) {
            $n++
            $secs = 0
            if ($it.content_summary) {
                $mDur = [regex]::Match([string]$it.content_summary, '(\d{1,2}:)?\d{1,3}:\d{2}')
                if ($mDur.Success) { $secs = ConvertTo-Seconds $mDur.Value }
            }
            $ticks = [long]-1
            if ($secs -gt 0) { $ticks = ([TimeSpan]::FromSeconds($secs)).Ticks }
            $entries.Add(@{
                Key = 'udemy:' + $courseId + ':' + $n
                Name = [string]$it.title
                Ticks = $ticks
                SizeText = '—'
                Display = $courseTitle + '  ◀  ' + [string]$section.title
                Tooltip = $url
                ThumbUrl = $null
            })
        }
    }
    return $entries
}

# --- أي صفحة أخرى: تقدير تقريبي من المدد الظاهرة في الصفحة ---
function Get-GenericPage([string]$url) {
    $html = Invoke-Http $url
    $mTitle = [regex]::Match($html, '<title>([^<]*)</title>')
    $pageTitle = ([uri]$url).Host
    if ($mTitle.Success -and $mTitle.Groups[1].Value.Trim()) {
        $pageTitle = [System.Net.WebUtility]::HtmlDecode($mTitle.Groups[1].Value.Trim())
    }
    $entries = New-Object System.Collections.Generic.List[object]

    # أولاً: مدد ISO 8601 من البيانات المنظمة (JSON-LD) — الأدق
    $isoMatches = [regex]::Matches($html, '"(?:duration|timeRequired)"\s*:\s*"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?"')
    if ($isoMatches.Count -gt 0) {
        $n = 0
        foreach ($m in $isoMatches) {
            $h = 0; $mi = 0; $s = 0
            if ($m.Groups[1].Success) { $h = [int]$m.Groups[1].Value }
            if ($m.Groups[2].Success) { $mi = [int]$m.Groups[2].Value }
            if ($m.Groups[3].Success) { $s = [int]$m.Groups[3].Value }
            $secs = $h * 3600 + $mi * 60 + $s
            if ($secs -le 0) { continue }
            $n++
            $entries.Add(@{
                Key = 'web:' + $url + ':iso:' + $n
                Name = ('{0} {1}' -f $script:L.WebClip, $n)
                Ticks = ([TimeSpan]::FromSeconds($secs)).Ticks
                SizeText = '—'
                Display = $pageTitle
                Tooltip = $url
                ThumbUrl = $null
            })
        }
        if ($entries.Count -gt 0) { return $entries }
    }

    # ثانياً: أنماط المدد النصية (12:34 أو 1:02:34) بعد إزالة وسوم HTML
    $text = [regex]::Replace($html, '<script[\s\S]*?</script>|<style[\s\S]*?</style>|<[^>]+>', ' ')
    $durMatches = [regex]::Matches($text, '(?<![\d:.\-/])((?:\d{1,2}:)?[0-5]?\d:[0-5]\d)(?![\d:.\-/])')
    $n = 0
    foreach ($m in $durMatches) {
        $secs = ConvertTo-Seconds $m.Groups[1].Value
        if ($secs -le 0 -or $secs -gt 36000) { continue }   # تجاهل القيم غير المنطقية
        $n++
        $entries.Add(@{
            Key = 'web:' + $url + ':txt:' + $n
            Name = ('{0} {1}' -f $script:L.WebClip, $n)
            Ticks = ([TimeSpan]::FromSeconds($secs)).Ticks
            SizeText = '—'
            Display = $pageTitle
            Tooltip = $url
            ThumbUrl = $null
        })
    }
    return $entries
}

# روابط يوتيوب فقط تُقرأ مباشرة من المصدر؛ كل الروابط الأخرى تُقرأ من الصفحة
# المفتوحة في متصفح المستخدم نفسه (بدون فتح مواقع أو بحث عبر الإنترنت)
function Add-WebUrl([string]$url) {
    if ($url -match '[?&]list=([A-Za-z0-9_\-]+)' -or $url -match 'youtu\.be/|youtube\.com/watch') {
        Set-Status $script:L.WebLoading
        Set-Busy $true
        DoEvents
        $entries = $null
        $failMsg = $null
        try {
            if ($url -match '[?&]list=([A-Za-z0-9_\-]+)') {
                $entries = Get-YouTubePlaylist $Matches[1]
            } else {
                $entries = Get-YouTubeVideo $url
            }
        } catch {
            $failMsg = ($script:L.WebError -f $_.Exception.Message)
        }
        Set-Busy $false
        if ($failMsg) { Set-Status $failMsg; [System.Media.SystemSounds]::Exclamation.Play(); return }
        if (-not $entries -or @($entries).Count -eq 0) {
            Set-Status $script:L.WebNoVideos
            [System.Media.SystemSounds]::Exclamation.Play()
            return
        }
        Add-Entries $entries
        return
    }
    # أي رابط آخر: التحليل من نافذة المتصفح المفتوحة
    Invoke-PageAnalysis $url
}

# ================= الواجهة (WPF حديثة + وضع ليلي/نهاري) =================
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Xaml

# تفعيل شريط عنوان داكن للنافذة (DWM) في الوضع الليلي
if (-not ('DwmHelper' -as [type])) {
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class DwmHelper {
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int val, int size);
    public static void SetDark(IntPtr h, bool dark) {
        if (h == IntPtr.Zero) return;
        int v = dark ? 1 : 0;
        DwmSetWindowAttribute(h, 20, ref v, 4);   // Win10 2004+/Win11
        DwmSetWindowAttribute(h, 19, ref v, 4);   // إصدارات أقدم
    }
}
"@
}

# نموذج بيانات الصف (INotifyPropertyChanged: يحدّث الإجماليات والشطب فور تغيّر ✓)
if (-not ('VideoItem' -as [type])) {
Add-Type -ReferencedAssemblies PresentationCore, WindowsBase, System @"
using System;
using System.ComponentModel;
using System.Windows.Media;
public class VideoItem : INotifyPropertyChanged {
    public event PropertyChangedEventHandler PropertyChanged;
    private void N(string p){ var h = PropertyChanged; if (h != null) h(this, new PropertyChangedEventArgs(p)); }
    private bool _checked = true;
    public bool IsChecked { get { return _checked; } set { _checked = value; N("IsChecked"); } }
    private int _index;
    public int Index { get { return _index; } set { _index = value; N("Index"); } }
    public string Name { get; set; }
    private string _dur;
    public string DurationText { get { return _dur; } set { _dur = value; N("DurationText"); } }
    public string SizeText { get; set; }
    public string Section { get; set; }
    public string CourseSection { get; set; }
    public ImageSource Thumb { get; set; }
    public long Ticks { get; set; }
    public string Tooltip { get; set; }
    public bool IsUnknown { get; set; }
    public bool Watched { get; set; }
    public string Key { get; set; }
}
"@
}

# لوحات ألوان الثيم (hex) — الوضع النهاري والليلي (رموز دلالية)
$script:WTheme = @{
    light = @{ IconColor='#5B63E6'; Window='#F4F6FB'; Surface='#FFFFFF'; Bar='#EDF1F8'; Header='#E7EDF6'; Text='#1A2233'; Sub='#5B6472'; Muted='#8C94A0'; Accent='#2563EB'; AccentHover='#1D4ED8'; AccentText='#FFFFFF'; Btn='#FFFFFF'; BtnHover='#E7EEF9'; BtnBorder='#CDD5E2'; Border='#D6DDE8'; Total='#1E50A0'; Grid='#E7ECF3'; RowAlt='#F7F9FC'; Thumb='#DEE3EB'; Dim='#AAB0BA'; Sel='#DCE8FA'; ProgBar='#2563EB'; ProgBg='#FFF7E6'; ProgText='#8A6D1F' }
    dark  = @{ IconColor='#F2A93B'; Window='#0F141C'; Surface='#1A2130'; Bar='#161C28'; Header='#202838'; Text='#E8ECF4'; Sub='#9CA6B4'; Muted='#6E7887'; Accent='#3B82F6'; AccentHover='#60A5FA'; AccentText='#FFFFFF'; Btn='#262F41'; BtnHover='#323E54'; BtnBorder='#37435A'; Border='#2A3446'; Total='#82B2FF'; Grid='#28303F'; RowAlt='#1E2636'; Thumb='#28303F'; Dim='#606A7A'; Sel='#2A3B57'; ProgBar='#3B82F6'; ProgBg='#2A2410'; ProgText='#E6C878' }
}

$script:XamlMain = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Video Duration" Height="700" Width="1080" MinWidth="720" MinHeight="480"
        WindowStartupLocation="CenterScreen" AllowDrop="True"
        FontFamily="Segoe UI" FontSize="13" Background="{DynamicResource Window}"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <Style x:Key="PrimaryButton" TargetType="Button">
      <Setter Property="Foreground" Value="{DynamicResource AccentText}"/>
      <Setter Property="Background" Value="{DynamicResource Accent}"/>
      <Setter Property="Height" Value="38"/>
      <Setter Property="MinWidth" Value="118"/>
      <Setter Property="Padding" Value="22,0"/>
      <Setter Property="Margin" Value="4,0"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" CornerRadius="8" Background="{TemplateBinding Background}">
              <ContentPresenter Margin="{TemplateBinding Padding}" HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="{DynamicResource AccentHover}"/>
              </Trigger>
              <Trigger Property="IsPressed" Value="True">
                <Setter TargetName="bd" Property="Background" Value="{DynamicResource AccentHover}"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="SecondaryButton" TargetType="Button">
      <Setter Property="Foreground" Value="{DynamicResource Text}"/>
      <Setter Property="Background" Value="{DynamicResource Btn}"/>
      <Setter Property="Height" Value="38"/>
      <Setter Property="MinWidth" Value="90"/>
      <Setter Property="Padding" Value="18,0"/>
      <Setter Property="Margin" Value="4,0"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="13"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="bd" CornerRadius="8" Background="{TemplateBinding Background}"
                    BorderBrush="{DynamicResource BtnBorder}" BorderThickness="1">
              <ContentPresenter Margin="{TemplateBinding Padding}" HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="bd" Property="Background" Value="{DynamicResource BtnHover}"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="IconButton" TargetType="Button" BasedOn="{StaticResource SecondaryButton}">
      <Setter Property="Width" Value="48"/>
      <Setter Property="Padding" Value="0"/>
      <Setter Property="FontFamily" Value="Segoe MDL2 Assets"/>
      <Setter Property="FontSize" Value="19"/>
    </Style>
    <Style x:Key="NiceCheck" TargetType="CheckBox">
      <Setter Property="Foreground" Value="{DynamicResource Text}"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="FontSize" Value="14"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <StackPanel Orientation="Horizontal" Background="Transparent">
              <ContentPresenter VerticalAlignment="Center" Margin="0,0,9,0"/>
              <Border x:Name="box" Width="22" Height="22" CornerRadius="6"
                      Background="{DynamicResource Surface}"
                      BorderBrush="{DynamicResource BtnBorder}" BorderThickness="1.5">
                <Path x:Name="tick" Stretch="Uniform" Margin="4.5" FlowDirection="LeftToRight"
                      Data="M2,9 L7,14 L16,3" Stroke="{DynamicResource AccentText}"
                      StrokeThickness="2.4" StrokeStartLineCap="Round" StrokeEndLineCap="Round"
                      StrokeLineJoin="Round" Visibility="Collapsed"/>
              </Border>
            </StackPanel>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="box" Property="Background" Value="{DynamicResource Accent}"/>
                <Setter TargetName="box" Property="BorderBrush" Value="{DynamicResource Accent}"/>
                <Setter TargetName="tick" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="box" Property="BorderBrush" Value="{DynamicResource Accent}"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="CellText" TargetType="TextBlock">
      <Setter Property="Foreground" Value="{DynamicResource Text}"/>
      <Setter Property="VerticalAlignment" Value="Center"/>
      <Setter Property="TextTrimming" Value="CharacterEllipsis"/>
      <Style.Triggers>
        <DataTrigger Binding="{Binding IsChecked}" Value="False">
          <Setter Property="Foreground" Value="{DynamicResource Dim}"/>
          <Setter Property="TextDecorations" Value="Strikethrough"/>
        </DataTrigger>
      </Style.Triggers>
    </Style>
    <Style x:Key="CellDur" TargetType="TextBlock" BasedOn="{StaticResource CellText}">
      <Setter Property="FontFamily" Value="Consolas"/>
      <Style.Triggers>
        <DataTrigger Binding="{Binding IsUnknown}" Value="True">
          <Setter Property="Foreground" Value="{DynamicResource Muted}"/>
          <Setter Property="FontFamily" Value="Segoe UI"/>
        </DataTrigger>
      </Style.Triggers>
    </Style>
    <Style x:Key="RowCheck" TargetType="CheckBox">
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="CheckBox">
            <Border x:Name="box" Width="20" Height="20" CornerRadius="5"
                    Background="{DynamicResource Surface}" BorderBrush="{DynamicResource BtnBorder}"
                    BorderThickness="1.5" HorizontalAlignment="Center" VerticalAlignment="Center">
              <Path x:Name="tick" Stretch="Uniform" Margin="4" FlowDirection="LeftToRight"
                    Data="M2,9 L7,14 L16,3" Stroke="{DynamicResource AccentText}" StrokeThickness="2.2"
                    StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round" Visibility="Collapsed"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsChecked" Value="True">
                <Setter TargetName="box" Property="Background" Value="{DynamicResource Accent}"/>
                <Setter TargetName="box" Property="BorderBrush" Value="{DynamicResource Accent}"/>
                <Setter TargetName="tick" Property="Visibility" Value="Visible"/>
              </Trigger>
              <Trigger Property="IsMouseOver" Value="True">
                <Setter TargetName="box" Property="BorderBrush" Value="{DynamicResource Accent}"/>
              </Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style TargetType="ScrollBar">
      <Setter Property="Background" Value="Transparent"/>
      <Setter Property="Width" Value="12"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="ScrollBar">
            <Grid Background="{DynamicResource Surface}">
              <Track x:Name="PART_Track" IsDirectionReversed="True">
                <Track.Thumb>
                  <Thumb>
                    <Thumb.Template>
                      <ControlTemplate TargetType="Thumb">
                        <Border CornerRadius="5" Background="{DynamicResource Dim}" Margin="3,2"/>
                      </ControlTemplate>
                    </Thumb.Template>
                  </Thumb>
                </Track.Thumb>
              </Track>
            </Grid>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <DockPanel LastChildFill="True">
    <!-- الشريط العلوي: صف الأزرار + صف اللصق -->
    <Border DockPanel.Dock="Top" Background="{DynamicResource Bar}" Padding="12,10"
            BorderBrush="{DynamicResource Border}" BorderThickness="0,0,0,1">
      <StackPanel>
        <WrapPanel Orientation="Horizontal">
          <Button x:Name="btnAddFolder" Style="{StaticResource PrimaryButton}"/>
          <Button x:Name="btnAddFiles"  Style="{StaticResource PrimaryButton}"/>
          <CheckBox x:Name="chkSubdirs" IsChecked="True" VerticalAlignment="Center"
                    Margin="14,0,10,0" Style="{StaticResource NiceCheck}"/>
          <Button x:Name="btnRemove" Style="{StaticResource SecondaryButton}"/>
          <Button x:Name="btnClear"  Style="{StaticResource SecondaryButton}"/>
          <Button x:Name="btnReport" Style="{StaticResource SecondaryButton}"/>
          <Button x:Name="btnTheme"  Style="{StaticResource IconButton}" Foreground="{DynamicResource IconColor}" Content="&#xE708;"/>
          <Button x:Name="btnLang"   Style="{StaticResource SecondaryButton}"/>
        </WrapPanel>
        <DockPanel Margin="0,10,0,0">
          <TextBlock x:Name="lblPath" DockPanel.Dock="Left" VerticalAlignment="Center"
                     Margin="2,0,10,0" Foreground="{DynamicResource Sub}"/>
          <Button x:Name="btnGo" DockPanel.Dock="Right" Style="{StaticResource PrimaryButton}"
                  Height="34" MinWidth="96"/>
          <Border CornerRadius="8" Background="{DynamicResource Surface}"
                  BorderBrush="{DynamicResource BtnBorder}" BorderThickness="1" Height="34">
            <TextBox x:Name="txtPath" BorderThickness="0" Background="Transparent"
                     Foreground="{DynamicResource Text}" VerticalContentAlignment="Center"
                     Padding="10,0" FlowDirection="LeftToRight"
                     CaretBrush="{DynamicResource Text}"/>
          </Border>
        </DockPanel>
      </StackPanel>
    </Border>

    <!-- شريط الحالة -->
    <Border x:Name="statusPanel" DockPanel.Dock="Bottom" Background="{DynamicResource Bar}"
            Padding="14,5" BorderBrush="{DynamicResource Border}" BorderThickness="0,1,0,0">
      <TextBlock x:Name="statusLabel" Foreground="{DynamicResource Sub}" FontSize="12"/>
    </Border>

    <!-- شريط الإجمالي -->
    <Border x:Name="totalPanel" DockPanel.Dock="Bottom" Background="{DynamicResource Bar}"
            Padding="16,10" BorderBrush="{DynamicResource Border}" BorderThickness="0,1,0,0">
      <StackPanel>
        <TextBlock x:Name="lblTotal" FontSize="17" FontWeight="SemiBold"
                   Foreground="{DynamicResource Total}"/>
        <TextBlock x:Name="lblStats" FontSize="12" Margin="0,4,0,0"
                   Foreground="{DynamicResource Sub}" TextWrapping="Wrap"/>
      </StackPanel>
    </Border>

    <!-- شريط التقدم -->
    <Border x:Name="progressPanel" DockPanel.Dock="Bottom" Background="{DynamicResource ProgBg}"
            Padding="14,8" Visibility="Collapsed">
      <StackPanel>
        <ProgressBar x:Name="progressBar" Height="8" Minimum="0" Maximum="100"
                     Foreground="{DynamicResource ProgBar}" Background="{DynamicResource Surface}"
                     BorderThickness="0"/>
        <TextBlock x:Name="lblProgress" Margin="0,6,0,0" FontSize="12"
                   Foreground="{DynamicResource ProgText}"/>
      </StackPanel>
    </Border>

    <!-- جدول الملفات -->
    <DataGrid x:Name="dataGrid" AutoGenerateColumns="False" HeadersVisibility="Column"
              CanUserAddRows="False" CanUserDeleteRows="False" CanUserReorderColumns="False"
              IsReadOnly="True" SelectionMode="Extended" SelectionUnit="FullRow"
              GridLinesVisibility="Horizontal" BorderThickness="0" RowHeight="36"
              Background="{DynamicResource Surface}" RowBackground="{DynamicResource Surface}"
              AlternatingRowBackground="{DynamicResource RowAlt}"
              HorizontalGridLinesBrush="{DynamicResource Grid}"
              Foreground="{DynamicResource Text}" FontSize="13">
      <DataGrid.Resources>
        <Style TargetType="DataGridColumnHeader">
          <Setter Property="Background" Value="{DynamicResource Header}"/>
          <Setter Property="Foreground" Value="{DynamicResource Sub}"/>
          <Setter Property="FontWeight" Value="SemiBold"/>
          <Setter Property="Padding" Value="10,8"/>
          <Setter Property="BorderThickness" Value="0,0,0,1"/>
          <Setter Property="BorderBrush" Value="{DynamicResource Border}"/>
          <Setter Property="HorizontalContentAlignment" Value="Left"/>
        </Style>
        <Style TargetType="DataGridCell">
          <Setter Property="Background" Value="Transparent"/>
          <Setter Property="BorderBrush" Value="Transparent"/>
          <Setter Property="Padding" Value="8,0"/>
          <Style.Triggers>
            <Trigger Property="IsSelected" Value="True">
              <Setter Property="Background" Value="{DynamicResource Sel}"/>
              <Setter Property="Foreground" Value="{DynamicResource Text}"/>
            </Trigger>
          </Style.Triggers>
        </Style>
      </DataGrid.Resources>
      <DataGrid.Columns>
        <DataGridTemplateColumn x:Name="colChk" Width="42" CanUserResize="False">
          <DataGridTemplateColumn.CellTemplate>
            <DataTemplate>
              <CheckBox IsChecked="{Binding IsChecked, Mode=TwoWay, UpdateSourceTrigger=PropertyChanged}"
                        Style="{StaticResource RowCheck}" HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </DataTemplate>
          </DataGridTemplateColumn.CellTemplate>
        </DataGridTemplateColumn>
        <DataGridTemplateColumn x:Name="colNum" Width="46">
          <DataGridTemplateColumn.CellTemplate>
            <DataTemplate>
              <TextBlock Text="{Binding Index}" Style="{StaticResource CellText}"
                         HorizontalAlignment="Center"/>
            </DataTemplate>
          </DataGridTemplateColumn.CellTemplate>
        </DataGridTemplateColumn>
        <DataGridTemplateColumn x:Name="colName" Width="2*" MinWidth="220">
          <DataGridTemplateColumn.CellTemplate>
            <DataTemplate>
              <StackPanel Orientation="Horizontal" ToolTip="{Binding Tooltip}">
                <Border Width="48" Height="27" CornerRadius="4" Margin="0,0,8,0"
                        Background="{DynamicResource Thumb}" ClipToBounds="True">
                  <Grid>
                    <TextBlock Text="&#x25B6;" HorizontalAlignment="Center" VerticalAlignment="Center"
                               Foreground="{DynamicResource Muted}" FontSize="10"/>
                    <Image Source="{Binding Thumb}" Stretch="UniformToFill"/>
                  </Grid>
                </Border>
                <TextBlock Text="{Binding Name}" Style="{StaticResource CellText}"/>
              </StackPanel>
            </DataTemplate>
          </DataGridTemplateColumn.CellTemplate>
        </DataGridTemplateColumn>
        <DataGridTemplateColumn x:Name="colDur" Width="100">
          <DataGridTemplateColumn.CellTemplate>
            <DataTemplate>
              <TextBlock Text="{Binding DurationText}" Style="{StaticResource CellDur}"/>
            </DataTemplate>
          </DataGridTemplateColumn.CellTemplate>
        </DataGridTemplateColumn>
        <DataGridTemplateColumn x:Name="colSize" Width="90">
          <DataGridTemplateColumn.CellTemplate>
            <DataTemplate>
              <TextBlock Text="{Binding SizeText}" Style="{StaticResource CellText}"/>
            </DataTemplate>
          </DataGridTemplateColumn.CellTemplate>
        </DataGridTemplateColumn>
        <DataGridTemplateColumn x:Name="colFolder" Width="1.5*" MinWidth="150">
          <DataGridTemplateColumn.CellTemplate>
            <DataTemplate>
              <TextBlock Text="{Binding Section}" Style="{StaticResource CellText}"
                         Foreground="{DynamicResource Sub}" ToolTip="{Binding Section}"/>
            </DataTemplate>
          </DataGridTemplateColumn.CellTemplate>
        </DataGridTemplateColumn>
      </DataGrid.Columns>
    </DataGrid>
  </DockPanel>
</Window>
'@

$window = [System.Windows.Markup.XamlReader]::Parse($script:XamlMain)

# مراجع العناصر
$btnAddFolder = $window.FindName('btnAddFolder')
$btnAddFiles  = $window.FindName('btnAddFiles')
$chkSubdirs   = $window.FindName('chkSubdirs')
$btnRemove    = $window.FindName('btnRemove')
$btnClear     = $window.FindName('btnClear')
$btnReport    = $window.FindName('btnReport')
$btnTheme     = $window.FindName('btnTheme')
$btnLang      = $window.FindName('btnLang')
$lblPath      = $window.FindName('lblPath')
$txtPath      = $window.FindName('txtPath')
$btnGo        = $window.FindName('btnGo')
$dataGrid     = $window.FindName('dataGrid')
$progressPanel = $window.FindName('progressPanel')
$progressBar  = $window.FindName('progressBar')
$lblProgress  = $window.FindName('lblProgress')
$lblTotal     = $window.FindName('lblTotal')
$lblStats     = $window.FindName('lblStats')
$statusLabel  = $window.FindName('statusLabel')
$colChk       = $window.FindName('colChk')
$colNum       = $window.FindName('colNum')
$colName      = $window.FindName('colName')
$colDur       = $window.FindName('colDur')
$colSize      = $window.FindName('colSize')
$colFolder    = $window.FindName('colFolder')

# مجموعة العناصر المرتبطة بالجدول
$script:Items = New-Object 'System.Collections.ObjectModel.ObservableCollection[VideoItem]'
$dataGrid.ItemsSource = $script:Items

# ================= أدوات مساعدة للواجهة =================
function DoEvents {
    if ($window) { $window.Dispatcher.Invoke([Action]{}, [System.Windows.Threading.DispatcherPriority]::Background) }
}
function Set-Busy([bool]$busy) {
    if ($busy) { $window.Cursor = [System.Windows.Input.Cursors]::Wait }
    else { $window.Cursor = $null }
    DoEvents
}
function Activate-Window { try { [void]$window.Activate() } catch { } }

# تحويل صورة System.Drawing.Bitmap إلى ImageSource خاصة بـ WPF
function ConvertTo-ImageSource($bmp) {
    if (-not $bmp) { return $null }
    try {
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $ms.Position = 0
        $bi = New-Object System.Windows.Media.Imaging.BitmapImage
        $bi.BeginInit()
        $bi.CacheOption = [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad
        $bi.StreamSource = $ms
        $bi.EndInit()
        $bi.Freeze()
        $ms.Dispose()
        return $bi
    } catch { return $null }
}

# دوال لم تعد ضرورية في WPF (التخطيط تلقائي) — تُترك فارغة للتوافق
function Position-ProgressControls { }
function Position-BottomLabels { }
function Set-ItemAppearance($item) { }

function Set-Status([string]$text) {
    $statusLabel.Text = $text
}

# ================= شريط التقدم =================
$script:ProgStart = $null
$script:ProgSectionsText = ''
$script:ProgVideosText = ''

function Show-Progress {
    $script:ProgStart = Get-Date
    $script:ProgSectionsText = ''
    $script:ProgVideosText = ''
    $progressBar.Value = 0
    $lblProgress.Text = ''
    $progressPanel.Visibility = 'Visible'
    DoEvents
}

function Update-Progress([int]$Percent, [string]$Stage) {
    if ($Percent -lt 0) { $Percent = 0 }
    if ($Percent -gt 100) { $Percent = 100 }
    $progressBar.Value = $Percent
    $parts = @(('%{0}' -f $Percent), $Stage)
    if ($script:ProgSectionsText) { $parts += $script:ProgSectionsText }
    if ($script:ProgVideosText)   { $parts += $script:ProgVideosText }
    if ($Percent -ge 10 -and $Percent -lt 100 -and $script:ProgStart) {
        $elapsed = ((Get-Date) - $script:ProgStart).TotalSeconds
        $eta = [int]($elapsed * (100 - $Percent) / $Percent)
        if ($eta -ge 1) { $parts += ($script:L.ProgEta -f $eta) }
    }
    $lblProgress.Text = ($parts -join '    |    ')
    Set-Status $Stage
    DoEvents
}

function Complete-Progress([string]$msg, [bool]$ok) {
    if ($ok) {
        $progressBar.Value = 100
        $parts = @($script:L.StageDone, $msg)
        if ($script:ProgSectionsText) { $parts += $script:ProgSectionsText }
        if ($script:ProgVideosText)   { $parts += $script:ProgVideosText }
        $lblProgress.Text = ($parts -join '    |    ')
    } else {
        $lblProgress.Text = $msg
        [System.Media.SystemSounds]::Exclamation.Play()
    }
    Set-Status $msg
    DoEvents
}

# ================= المنطق =================
function Update-Numbers {
    $n = 0
    foreach ($item in $script:Items) { $n++; $item.Index = $n }
}

function Update-Totals {
    $ticks = [long]0
    $excluded = 0
    $unknown = 0
    foreach ($item in $script:Items) {
        if (-not $item.IsChecked) { $excluded++; continue }
        $t = [long]$item.Ticks
        if ($t -gt 0) { $ticks += $t } else { $unknown++ }
    }
    $ts = [TimeSpan]::FromTicks($ticks)
    $parts = @()
    if ([int][Math]::Floor($ts.TotalDays) -gt 0) { $parts += ('{0} {1}' -f [int][Math]::Floor($ts.TotalDays), $script:L.UnitDay) }
    if ($ts.Hours -gt 0)   { $parts += ('{0} {1}' -f $ts.Hours, $script:L.UnitHour) }
    if ($ts.Minutes -gt 0) { $parts += ('{0} {1}' -f $ts.Minutes, $script:L.UnitMin) }
    $parts += ('{0} {1}' -f $ts.Seconds, $script:L.UnitSec)
    $lblTotal.Text = ('{0}: {1}   ({2})' -f $script:L.TotalPrefix, (Format-Duration $ts), ($parts -join $script:L.JoinWord))

    if ($script:Items.Count -eq 0) {
        $lblStats.Text = $script:L.EmptyHint
    } else {
        $msg = ($script:L.StatsCount -f $script:Items.Count)
        if ($excluded -gt 0) { $msg += '   |   ' + ($script:L.StatsExcl -f $excluded) }
        if ($unknown -gt 0)  { $msg += '   |   ' + ($script:L.StatsUnk -f $unknown) }
        $msg += '   —   ' + $script:L.StatsHint
        $lblStats.Text = $msg
    }
}

# مُعالِج تغيّر ✓ لكل عنصر → إعادة حساب الإجمالي
$script:ItemChangedHandler = {
    param($s, $e)
    if ($e.PropertyName -eq 'IsChecked' -and -not $script:SuspendEvents) { Update-Totals }
}

# $Entries: عناصر @{ Key; Name; Ticks(اختياري); SizeText(اختياري); Display; Tooltip(اختياري); ThumbUrl(اختياري); FilePath(اختياري) }
function Add-Entries($Entries) {
    $new = @($Entries | Where-Object { -not $script:AddedPaths.Contains([string]$_.Key) })
    if ($new.Count -eq 0) {
        Set-Status $script:L.NoNew
        return
    }
    Set-Busy $true
    $script:SuspendEvents = $true
    $i = 0
    foreach ($entry in $new) {
        $i++
        Set-Status ($script:L.Reading -f $i, $new.Count, $entry.Name)
        if ($i % 3 -eq 0) { DoEvents }

        $ticks = [long]-1
        $sizeText = '—'
        if ($entry.ContainsKey('FilePath') -and $entry.FilePath) {
            $dur = Get-VideoDuration $entry.FilePath
            if ($dur) { $ticks = $dur.Ticks }
            try { $sizeText = Format-Size ((Get-Item -LiteralPath $entry.FilePath).Length) } catch { }
        } else {
            if ($entry.ContainsKey('Ticks')) { $ticks = [long]$entry.Ticks }
            if ($entry.ContainsKey('SizeText') -and $entry.SizeText) { $sizeText = $entry.SizeText }
        }

        # صورة الغلاف
        $thumb = $null
        try {
            if ($entry.ContainsKey('FilePath') -and $entry.FilePath) {
                $bmp = [VideoTool.Thumbnailer]::GetThumbnail($entry.FilePath, $THUMB_W, $THUMB_H)
                $thumb = ConvertTo-ImageSource $bmp
                if ($bmp) { $bmp.Dispose() }
            } elseif ($entry.ContainsKey('ThumbUrl') -and $entry.ThumbUrl) {
                Set-Status ($script:L.WebThumbs -f $i, $new.Count)
                $bmp = Get-WebImage $entry.ThumbUrl
                $thumb = ConvertTo-ImageSource $bmp
                if ($bmp) { $bmp.Dispose() }
            }
        } catch { $thumb = $null }

        $vi = New-Object VideoItem
        $vi.Key  = [string]$entry.Key
        $vi.Name = [string]$entry.Name
        $vi.IsChecked = $true
        $vi.Thumb = $thumb
        $vi.Ticks = $ticks
        if ($ticks -gt 0) {
            $vi.DurationText = (Format-Duration ([TimeSpan]::FromTicks($ticks)))
            $vi.IsUnknown = $false
        } else {
            $vi.DurationText = $script:L.Unknown
            $vi.IsUnknown = $true
        }
        $vi.SizeText = $sizeText
        $vi.Section = [string]$entry.Display
        if ($entry.ContainsKey('Tooltip') -and $entry.Tooltip) { $vi.Tooltip = [string]$entry.Tooltip }
        elseif ($entry.ContainsKey('FilePath')) { $vi.Tooltip = [string]$entry.FilePath }
        $sec = ''
        if ($entry.ContainsKey('Section') -and $entry.Section) { $sec = [string]$entry.Section }
        $vi.CourseSection = $sec
        if ($entry.ContainsKey('Watched') -and $entry.Watched) { $vi.Watched = $true }
        $vi.add_PropertyChanged($script:ItemChangedHandler)
        $script:Items.Add($vi)
        [void]$script:AddedPaths.Add([string]$entry.Key)
    }
    Update-Numbers
    $script:SuspendEvents = $false
    Set-Busy $false
    Set-Status ($script:L.Added -f $new.Count)
    Update-Totals
}

function Add-Paths([string[]]$Paths) {
    $entries = New-Object System.Collections.Generic.List[object]
    foreach ($p in $Paths) {
        if (Test-Path -LiteralPath $p -PathType Container) {
            $vids = New-Object System.Collections.Generic.List[string]
            Collect-Videos $p ($chkSubdirs.IsChecked -eq $true) $vids
            foreach ($v in $vids) {
                $entries.Add(@{ Key = $v; Name = [System.IO.Path]::GetFileName($v); FilePath = $v; Display = (Get-DisplayDir $v $p) })
            }
        } elseif (Test-Path -LiteralPath $p -PathType Leaf) {
            $ext = [System.IO.Path]::GetExtension($p).ToLower()
            if ($script:VideoExtensions -contains $ext) {
                $entries.Add(@{ Key = $p; Name = [System.IO.Path]::GetFileName($p); FilePath = $p; Display = (Get-DisplayDir $p $null) })
            }
        }
    }
    Add-Entries $entries
}

# تحويل الأرقام العربية-الهندية (٠-٩ و ۰-۹) إلى أرقام لاتينية حتى تُقرأ المدد
function Convert-ArabicDigits([string]$s) {
    $sb = New-Object System.Text.StringBuilder $s.Length
    foreach ($ch in $s.ToCharArray()) {
        $c = [int]$ch
        if ($c -ge 0x0660 -and $c -le 0x0669) { [void]$sb.Append([char](48 + $c - 0x0660)) }
        elseif ($c -ge 0x06F0 -and $c -le 0x06F9) { [void]$sb.Append([char](48 + $c - 0x06F0)) }
        else { [void]$sb.Append($ch) }
    }
    return $sb.ToString()
}

# أنماط التعرف على بنية صفحات الكورسات
$script:SectionHeadRe = '(?i)^\s*(?:القسم|الوحدة|الفصل|الجزء|المحور|الأسبوع|section|module|chapter|unit|week)\b'
$script:LessonCountRe = '(?i)\d+\s*(?:دروس|درس(?:ًا|اً)?|محاضرات|محاضرة|فيديوهات|فيديو|حلقات|حلقة|lessons?|lectures?|videos?|episodes?)(?![a-z])'
$script:PureCountRe   = '(?i)^\s*\d+\s*(?:دروس|درس(?:ًا|اً)?|محاضرات|محاضرة|فيديوهات|فيديو|حلقات|حلقة|lessons?|lectures?|videos?|episodes?)\s*$'
$script:WatchedRe     = '[✓✔✅☑]|(?i)\b(?:completed?|watched|finished|viewed)\b|مكتمل|اكتمل|تمت\s*(?:المشاهدة|مشاهدته)'
$script:TotalLineRe   = '(?i)المدة الكلية|إجمالي المدة|اجمالي المدة|مجموع المدة|مدة الكورس|total\s*(?:duration|time|length)|course length'
$script:ProgressRe    = '^\s*\d+\s*/\s*\d+\b'   # مؤشر تقدم مثل "0 / 32 درس" — ليس قسماً ولا فيديو

# تحليل نص متعدد الأسطر واستخراج المدد وأسماء الدروس، مع تتبع القسم الحالي
# وحالة المشاهدة. إذا كانت المدة على سطر لوحدها يُؤخذ الاسم من السطر السابق
# (شكل صفحات الكورسات عند النسخ)
function Parse-DurationLines([string[]]$lines, [string]$display, [string]$keyPrefix) {
    $entries = New-Object System.Collections.Generic.List[object]
    $trimChars = [char[]]@("`t"[0], ' ', ',', '|', '-', [char]0x2013, [char]0x2014, [char]0x2022, ':')
    $n = 0
    $prev = ''
    $section = ''
    foreach ($line in $lines) {
        $t = $line.Trim()
        if (-not $t) { continue }
        if ($t -match '[٠-٩۰-۹]') { $t = Convert-ArabicDigits $t }
        # أسطر الملخصات (المدة الكلية/الإجمالي) ليست فيديوهات
        if ($t -match $script:TotalLineRe) { $prev = ''; continue }
        $m = [regex]::Matches($t, '(?<![\d:])(?:\d{1,2}:)?[0-5]?\d:[0-5]\d(?![\d:])')
        if ($m.Count -eq 0) {
            if ($t -match $script:ProgressRe) { $prev = ''; continue }
            if ($t.Length -le 150) {
                # سطر بلا مدة: عنوان قسم أو اسم درس مدته في السطر التالي
                if ($t.Length -le 100 -and ($t -match $script:SectionHeadRe -or $t -match $script:LessonCountRe)) {
                    # عدّاد الدروس وحده ("32 درسًا") ليس اسم قسم — يمهّد لمدة إجمالية تالية
                    if ($t -match $script:SectionHeadRe) { $section = $t.Trim($trimChars) }
                    $prev = ''
                } else {
                    $prev = $t
                }
            }
            continue
        }
        $mm = $m[$m.Count - 1]
        $durText = $mm.Value
        # تجاهل توقيتات الساعة مثل "12:30 PM"
        $after = $t.Substring($mm.Index + $mm.Length).TrimStart()
        if ($after -match '^(?i)(am|pm)\b') { $prev = ''; continue }
        $secs = ConvertTo-Seconds $durText
        if ($secs -le 0 -or $secs -gt 86400) { $prev = ''; continue }
        # سطر يبدأ بعنوان قسم ومعه عدد دروس ومدة إجمالية (نمط Udemy):
        # سجّله قسماً جديداً ولا تحسبه فيديو
        if ($t -match $script:SectionHeadRe -and $t -match $script:LessonCountRe) {
            $secName = ($t -replace [regex]::Escape($durText), '') -replace $script:LessonCountRe, ''
            $section = $secName.Trim($trimChars)
            $prev = ''
            continue
        }
        $watched = [bool]($t -match $script:WatchedRe)
        $n++
        $label = ($t -replace [regex]::Escape($durText), '') -replace '[✓✔✅☑]', ''
        # إزالة كلمات الحالة من طرفي الاسم فقط (كي لا تُشوَّه أسماء دروس حقيقية)
        $label = $label -replace '(?i)^\s*(?:مكتمل|اكتمل|تمت المشاهدة|تمت مشاهدته|completed?|watched|finished|viewed)\b[\s:،,]*', ''
        $label = $label -replace '(?i)[\s:،,]*\b(?:مكتمل|اكتمل|تمت المشاهدة|تمت مشاهدته|completed?|watched|finished|viewed)\s*$', ''
        $label = $label.Trim($trimChars)
        if (-not $label -and $prev) {
            $label = $prev
            if ($prev -match $script:WatchedRe) { $watched = $true }
        }
        # مدة يتيمة بلا اسم قريب، أو اسمها مؤشر تقدم/عدّاد دروس = مدة إجمالية
        # لبطاقة كورس أو ملخص — ليست فيديو (كانت تظهر سابقاً باسم "مقطع 1")
        if (-not $label -or $label -match $script:ProgressRe -or $label -match $script:PureCountRe) {
            $n--; $prev = ''; continue
        }
        if ($label.Length -gt 150) { $label = $label.Substring(0, 150) + [char]0x2026 }
        $prev = ''
        $disp = $display
        if ($section) { $disp = $section }
        $entries.Add(@{
            Key = $keyPrefix + $n + ':' + $durText + ':' + $label
            Name = $label
            Ticks = ([TimeSpan]::FromSeconds($secs)).Ticks
            SizeText = '—'
            Display = $disp
            Tooltip = $t
            Section = $section
            Watched = $watched
        })
    }
    return ,$entries
}

# ================= محرك قراءة صفحة المتصفح (UI Automation) =================
# لا يفتح مواقع ولا يكتب في المتصفح إطلاقاً — يقرأ ويتفاعل مع الصفحة المفتوحة فقط

# مهلة عشوائية قصيرة تحاكي الإيقاع البشري وتمنح الصفحة وقتاً للاستجابة
$script:Rng = New-Object System.Random
function Wait-Human([int]$minMs, [int]$maxMs) {
    Start-Sleep -Milliseconds ($script:Rng.Next($minMs, $maxMs + 1))
}

# توحيد شكل الرابط للمقارنة (بدون بروتوكول أو / أخيرة أو www)
function Get-NormalizedUrl([string]$u) {
    $u = $u.Trim().ToLower() -replace '^https?://', '' -replace '^www\.', ''
    $u = $u.Split('#')[0]
    return $u.TrimEnd('/')
}

# كل الروابط الظاهرة في أشرطة عناوين نافذة متصفح واحدة
function Get-WindowUrls([IntPtr]$h) {
    $urls = New-Object System.Collections.Generic.List[string]
    try {
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($h)
        $condEdit = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Edit)
        $edits = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condEdit)
        foreach ($edit in $edits) {
            $vp = $null
            try { $vp = $edit.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern) } catch { continue }
            if (-not $vp) { continue }
            $val = [string]$vp.Current.Value
            if ($val) { $urls.Add($val) }
        }
    } catch { }
    return ,$urls
}

# البحث في كل نوافذ المتصفحات عن النافذة المفتوحة على هذا الرابط.
# درجات المطابقة: تطابق تام ← تطابق جزئي (بادئة) ← نفس النطاق ← نافذة
# المتصفح الوحيدة ← أحدث نافذة متصفح استخداماً (أفضل تخمين بدل الفشل)
function Find-BrowserWindowByUrl([string]$url) {
    $target = Get-NormalizedUrl $url
    $targetHost = ''
    try { $targetHost = (([uri]$url).Host -replace '^www\.', '').ToLower() } catch { }
    $browsers = [VideoTool.Win32]::FindAllBrowsers()
    if ($browsers.Count -eq 0) { return [IntPtr]::Zero }
    $prefixHit = [IntPtr]::Zero
    $hostHit = [IntPtr]::Zero
    foreach ($h in $browsers) {
        foreach ($val in (Get-WindowUrls $h)) {
            $nv = Get-NormalizedUrl $val
            if (-not $nv) { continue }
            if ($nv -eq $target) { return $h }
            if ($prefixHit -eq [IntPtr]::Zero -and $nv.Length -ge 12 -and $target.Length -ge 12 -and
                ($nv.StartsWith($target) -or $target.StartsWith($nv))) { $prefixHit = $h }
            if ($hostHit -eq [IntPtr]::Zero -and $targetHost -and $nv.StartsWith($targetHost)) { $hostHit = $h }
        }
    }
    if ($prefixHit -ne [IntPtr]::Zero) { return $prefixHit }
    if ($hostHit -ne [IntPtr]::Zero) { return $hostHit }
    if ($browsers.Count -eq 1) { return $browsers[0] }
    # لا تطابق: الأرجح أن المستخدم نسخ الرابط للتو من آخر متصفح استخدمه (أعلى الترتيب)
    return $browsers[0]
}

# إيجاد عنصر مستند الصفحة داخل نافذة المتصفح (يعاد استخدامه بعد تغيّر المحتوى)
function Get-PageDocument([IntPtr]$hwnd, [int]$tries) {
    $condDoc = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Document)
    for ($i = 0; $i -lt $tries; $i++) {
        try {
            $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            $doc = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condDoc)
            if ($doc) { return $doc }
        } catch { }
        Start-Sleep -Milliseconds 500
    }
    return $null
}

# فتح الأقسام المطوية داخل منطقة المحتوى فقط — يتجاهل أزرار الشريط العلوي
# (قوائم الحساب والإشعارات والسلة) حتى لا يفتحها بالخطأ ويحجب الصفحة
function Expand-PageSections($doc, [ref]$SectionsDone, [ref]$SectionsTotal, [double]$pB = 22, [double]$pS = 20) {
    $condExp = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::IsExpandCollapsePatternAvailableProperty, $true)
    $seen = New-Object 'System.Collections.Generic.HashSet[string]'
    $docRect = $doc.Current.BoundingRectangle
    for ($round = 0; $round -lt 5; $round++) {
        $collapsed = @()
        try {
            $all = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condExp)
            foreach ($el in $all) {
                try {
                    $r = $el.Current.BoundingRectangle
                    # استبعاد عناصر الترويسة العلوية (أزرار الحساب/الإشعارات) والأيقونات الصغيرة
                    if ($r.Top -lt ($docRect.Top + 110)) { continue }
                    if ($r.Width -gt 0 -and $r.Width -lt 70) { continue }
                    $p = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
                    if ($p.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) {
                        $id = '' + $el.GetRuntimeId()
                        if ($seen.Add($id)) { $collapsed += ,@($el, $p) }
                    }
                } catch { }
            }
        } catch { }
        if ($collapsed.Count -eq 0) { break }
        $SectionsTotal.Value += $collapsed.Count

        foreach ($pair in $collapsed) {
            $el = $pair[0]; $p = $pair[1]
            try {
                try { $el.GetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern).ScrollIntoView() } catch { }
                $done = $false
                try { $p.Expand(); $done = $true } catch { }
                if (-not $done) {
                    try { $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); $done = $true } catch { }
                }
                if (-not $done) {
                    # نقرة فأرة حقيقية على العنصر نفسه
                    try {
                        $pt = $el.GetClickablePoint()
                        [VideoTool.Win32]::ClickAt([int]$pt.X, [int]$pt.Y)
                    } catch { }
                }
            } catch { }
            $SectionsDone.Value++
            Update-Progress -Percent ([int]($pB + $pS * [Math]::Min(1.0, $SectionsDone.Value / [Math]::Max(1, $SectionsTotal.Value)))) `
                -Stage ($script:L.StageExpand -f $SectionsDone.Value, $SectionsTotal.Value)
            Wait-Human 140 380   # إيقاع نقر طبيعي غير آلي
        }
        Wait-Human 600 1000   # مهلة لظهور المحتوى الجديد قبل الجولة التالية
    }
}

# كل الحاويات القابلة للتمرير داخل الصفحة (القائمة الجانبية للدروس، قائمة الأقسام...)
function Get-ScrollableAreas($doc) {
    $areas = New-Object System.Collections.Generic.List[object]
    try {
        $sp = $doc.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
        if ($sp.Current.VerticallyScrollable) { $areas.Add($sp) }
    } catch { }
    try {
        $condScroll = New-Object System.Windows.Automation.PropertyCondition(
            [System.Windows.Automation.AutomationElement]::IsScrollPatternAvailableProperty, $true)
        $els = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condScroll)
        $ranked = @()
        foreach ($el in $els) {
            try {
                $p = $el.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
                if (-not $p.Current.VerticallyScrollable) { continue }
                $r = $el.Current.BoundingRectangle
                $ranked += ,@(($r.Width * $r.Height), $p)
            } catch { }
        }
        # أكبر ثلاث حاويات داخلية (مساحةً): المحتوى الرئيسي والقائمة الجانبية وقائمة الدروس
        foreach ($pair in ($ranked | Sort-Object { -$_[0] } | Select-Object -First 3)) {
            $areas.Add($pair[1])
        }
    } catch { }
    return ,$areas
}

# قراءة نص الصفحة كاملاً دفعة واحدة عبر TextPattern — أوثق طريقة مع متصفحات
# Chromium وفايرفوكس، وتلتقط كل المحتوى المرسوم حتى لو كانت شجرة العناصر ناقصة
function Get-DocTextLines($doc) {
    try {
        $tp = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
        $txt = $tp.DocumentRange.GetText(2147483647)
        if ($txt -and $txt.Trim().Length -gt 0) {
            $lines = New-Object System.Collections.Generic.List[string]
            foreach ($s in ($txt -split "\r?\n")) {
                if ($s.Trim()) { $lines.Add($s) }
            }
            if ($lines.Count -gt 0) { return ,$lines }
        }
    } catch { }
    return $null
}

# أفضل نص متاح للصفحة: TextPattern أولاً، وإن كان شحيحاً تُجرَّب شجرة عناصر
# النص القديمة ويُعتمد الأغزر — إعادة محاولة تلقائية بطريقة مختلفة
function Get-BestPageLines($doc) {
    $a = Get-DocTextLines $doc
    if ($a -and $a.Count -ge 8) { return ,$a }
    $b = Get-PageLines $doc
    if ($a -and $a.Count -ge $b.Count) { return ,$a }
    return ,$b
}

# انتظار استقرار محتوى الصفحة — الصفحات الديناميكية تكمل الرسم بعد لحظات
function Wait-PageStable($doc, [int]$maxMs) {
    $prevLen = -1
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt $maxMs) {
        $len = 0
        try {
            $tp = $doc.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern)
            $len = $tp.DocumentRange.GetText(2147483647).Length
        } catch { }
        if ($len -gt 100 -and $len -eq $prevLen) { return }
        $prevLen = $len
        Wait-Human 400 700
        DoEvents
    }
}

# خطة أخيرة: تحديد كل نص الصفحة ونسخه (Ctrl+A ثم Ctrl+C) مع صون حافظة المستخدم
function Get-ClipboardPageLines([IntPtr]$hwnd) {
    $lines = New-Object System.Collections.Generic.List[string]
    $oldText = $null
    try { if ([System.Windows.Forms.Clipboard]::ContainsText()) { $oldText = [System.Windows.Forms.Clipboard]::GetText() } } catch { }
    try {
        [void][VideoTool.Win32]::SetForegroundWindow($hwnd)
        Wait-Human 350 550
        try { [System.Windows.Forms.Clipboard]::Clear() } catch { }
        [System.Windows.Forms.SendKeys]::SendWait('^a')
        Wait-Human 250 450
        [System.Windows.Forms.SendKeys]::SendWait('^c')
        Wait-Human 450 700
        $txt = ''
        try { $txt = [System.Windows.Forms.Clipboard]::GetText() } catch { }
        if ($txt) {
            foreach ($s in ($txt -split "\r?\n")) {
                if ($s.Trim()) { $lines.Add($s) }
            }
        }
    } finally {
        try { if ($null -ne $oldText) { [System.Windows.Forms.Clipboard]::SetText($oldText) } } catch { }
    }
    return ,$lines
}

# جمع كل نصوص الصفحة بترتيبها من شجرة إمكانية الوصول (احتياط لـ TextPattern)
function Get-PageLines($doc) {
    $lines = New-Object System.Collections.Generic.List[string]
    $cache = New-Object System.Windows.Automation.CacheRequest
    $cache.Add([System.Windows.Automation.AutomationElement]::NameProperty)
    $cache.AutomationElementMode = [System.Windows.Automation.AutomationElementMode]::None
    $condText = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Text)
    $act = $cache.Activate()
    try {
        $texts = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condText)
        $prev = ''
        foreach ($t in $texts) {
            $name = ''
            try { $name = [string]$t.Cached.Name } catch { }
            if ($name -and $name -ne $prev) { $lines.Add($name); $prev = $name }
        }
    } finally { $act.Dispose() }
    return ,$lines
}

# دمج أسطر نصية محلَّلة مع ما سبق جمعه (بدون تكرار نفس الدرس)
function Merge-ParsedLines($lines, [string]$title, $merged, $seenKeys) {
    $entries = Parse-DurationLines @($lines) $title 'tmp:'
    $new = 0
    foreach ($e in $entries) {
        $k = $e.Name + '|' + $e.Ticks
        if ($seenKeys.Add($k)) { $merged.Add($e); $new++ }
        elseif ($e.Section -or $e.Watched) {
            # لقطة أحدث قد تعرف القسم/الحالة التي فاتت اللقطة الأولى — أكمل النواقص
            foreach ($old in $merged) {
                if (($old.Name + '|' + $old.Ticks) -ne $k) { continue }
                if ($e.Section -and -not $old.Section) { $old.Section = $e.Section; $old.Display = $e.Display }
                if ($e.Watched) { $old.Watched = $true }
                break
            }
        }
    }
    return $new
}

# لقطة حصاد: استخراج نصوص الصفحة وتحليلها ودمج الجديد مع ما سبق (بدون تكرار)
function Merge-PageSnapshot($doc, [string]$title, $merged, $seenKeys) {
    $lines = Get-BestPageLines $doc
    return (Merge-ParsedLines $lines $title $merged $seenKeys)
}

# اسم الصفحة من عنوان النافذة (بعد إزالة اسم المتصفح وعدد التبويبات)
function Get-CleanTitle([IntPtr]$hwnd, [string]$fallbackUrl) {
    $title = [VideoTool.Win32]::TitleOf($hwnd)
    $title = $title -replace '[​-‍﻿]', ''          # إزالة المحارف الصفرية
    $title = $title -replace '\s+and \d+ more pages?\b.*$', ''     # "and N more page - ..."
    $title = $title -replace '\s*[-–]\s*(Google Chrome|Microsoft\s*Edge|Mozilla Firefox|Xvast|Brave|Opera|Chromium|Vivaldi)(\s*[-–].*)?$', ''
    $title = $title.Trim()
    if (-not $title) { try { $title = ([uri]$fallbackUrl).Host } catch { $title = $fallbackUrl } }
    if ($title.Length -gt 80) { $title = $title.Substring(0, 80) + [char]0x2026 }
    return $title
}

# الانتقال برابط داخل نفس تبويب المتصفح عبر شريط العنوان (Ctrl+L ثم لصق)
# مع صون حافظة المستخدم — يُستخدم للدخول إلى كورسات الصفحة والعودة منها
function Navigate-BrowserTo([IntPtr]$hwnd, [string]$url) {
    [void][VideoTool.Win32]::SetForegroundWindow($hwnd)
    Wait-Human 300 500
    # لا نرسل أي مفاتيح إن لم تكن نافذة المتصفح هي النشطة فعلاً
    if ([VideoTool.Win32]::GetForegroundWindow() -ne $hwnd) { return $false }
    $old = $null
    try { if ([System.Windows.Forms.Clipboard]::ContainsText()) { $old = [System.Windows.Forms.Clipboard]::GetText() } } catch { }
    try {
        [System.Windows.Forms.Clipboard]::SetText($url)
        [System.Windows.Forms.SendKeys]::SendWait('^l')
        Wait-Human 200 350
        [System.Windows.Forms.SendKeys]::SendWait('^v')
        Wait-Human 150 300
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
    } catch {
        return $false
    } finally {
        try { if ($null -ne $old) { [System.Windows.Forms.Clipboard]::SetText($old) } } catch { }
    }
    # انتظار وصول الصفحة الجديدة فعلاً: يظهر رابطها في شريط العنوان
    $targetNorm = Get-NormalizedUrl $url
    for ($w = 0; $w -lt 16; $w++) {
        Start-Sleep -Milliseconds 500
        DoEvents
        $arrived = $false
        foreach ($v in (Get-WindowUrls $hwnd)) {
            if ((Get-NormalizedUrl $v) -eq $targetNorm) { $arrived = $true; break }
        }
        if ($arrived) { break }
    }
    Wait-Human 500 800   # مهلة قصيرة لبدء رسم المحتوى
    return $true
}

# روابط صفحات الكورسات داخل الصفحة الحالية (بطاقات لوحة التحكم/الفهرس):
# روابط من نفس النطاق تحتوي مقطع /course/ متبوعاً بمعرّف، مع استبعاد
# روابط الدروس والسلة وما شابه
# تنظيف اسم الكورس المأخوذ من نص بطاقته (إزالة كلمات الشارات والسعر والأزرار)
function Clean-CourseName([string]$name) {
    if (-not $name) { return '' }
    $name = $name -replace '\s+', ' '
    $name = $name -replace '(?i)\$\s*\d[\d.,]*', ' '
    $name = $name -replace '(?im)\b(مجاني|مجانا|مبتدئ|متوسط|متقدم|جديد|الأكثر رواجاً|عرض التفاصيل|ابدأ الآن|سجل مجاناً|التحق الآن|free|beginner|intermediate|advanced|new|view details|enroll( now)?|start( now)?)\b', ' '
    $name = ($name -replace '\s+', ' ').Trim(([char[]]@(' ', '-', [char]0x2013, [char]0x2014, [char]0x2022, ':', '|', "`t"[0])))
    if ($name.Length -gt 90) { $name = $name.Substring(0, 90) + [char]0x2026 }
    return $name
}

function Get-CourseLinks($doc, [string]$currentUrl) {
    $found = New-Object System.Collections.Generic.List[object]
    $seen = New-Object 'System.Collections.Generic.HashSet[string]'
    $curNorm = Get-NormalizedUrl $currentUrl
    $curHost = ''
    try { $curHost = (([uri]$currentUrl).Host -replace '^www\.', '').ToLower() } catch { }
    $condLink = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Hyperlink)
    $links = $null
    try { $links = $doc.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condLink) } catch { return ,$found }
    foreach ($ln in $links) {
        $u = ''
        try { $u = [string]$ln.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).Current.Value } catch { continue }
        if (-not $u) { continue }
        if ($u -match '^/') { $u = 'https://' + $curHost + $u }
        if ($u -notmatch '^https?://') { continue }
        try { $uHost = ((([uri]$u).Host) -replace '^www\.', '').ToLower() } catch { continue }
        # نفس النطاق أو نطاق فرعي تابع له (learn.site.com ↔ site.com)
        if ($uHost -ne $curHost -and -not ($curHost -and ($uHost.EndsWith('.' + $curHost) -or $curHost.EndsWith('.' + $uHost)))) { continue }
        # استخرج معرّف الكورس من /courses/<id> مهما جاء بعده (درس/تبويب)، حتى
        # تُلتقط بطاقات لوحة التحكم التي تربط مباشرةً بمشغّل الدرس
        $mC = [regex]::Match($u, '(?i)/courses?/([^/?#]{3,})')
        if (-not $mC.Success) { continue }
        $courseId = $mC.Groups[1].Value.ToLower()
        if ($courseId -match '^(new|create|all|search|category|categories|catalog)$') { continue }
        # طبّع إلى جذر الكورس (يعرض المنهج كاملاً بدل مشغّل درس مفرد)
        $root = ($u.Substring(0, $mC.Index) + $mC.Value).Split('?')[0].Split('#')[0]
        if ((Get-NormalizedUrl $root) -eq $curNorm) { continue }
        if (-not $seen.Add($courseId)) { continue }
        $name = ''
        try { $name = Clean-CourseName ([string]$ln.Current.Name) } catch { }
        $found.Add(@{ Url = $root; Name = $name })
    }
    return ,$found
}

# قراءة كاملة للصفحة المعروضة حالياً في النافذة: انتظار الاستقرار ← حصاد أولي
# ← فتح الأقسام ← تمرير كل قائمة ← نسخ احتياطي عند شح النتائج.
# $pB و $pS: بداية ومدى نسبة التقدم المخصصة لهذه الصفحة من الشريط الكلي
function Read-CurrentPage([IntPtr]$hwnd, [string]$title, [double]$pB, [double]$pS) {
    $merged = New-Object System.Collections.Generic.List[object]
    $seenKeys = New-Object 'System.Collections.Generic.HashSet[string]'
    $doc = Get-PageDocument $hwnd 10
    if (-not $doc) { return ,$merged }

    # 1) انتظار استقرار المحتوى الديناميكي ثم حصاد أولي لما هو ظاهر
    Update-Progress -Percent ([int]$pB) -Stage $script:L.StageWait
    Wait-PageStable $doc 6000
    Update-Progress -Percent ([int]($pB + 0.06 * $pS)) -Stage $script:L.StageExtract
    [void](Merge-PageSnapshot $doc $title $merged $seenKeys)
    $script:ProgVideosText = ($script:L.ProgVideos -f $merged.Count)

    # 2) فتح الأقسام المطوية داخل منطقة المحتوى ثم حصاد ما ظهر
    $secDone = 0; $secTotal = 0
    Update-Progress -Percent ([int]($pB + 0.12 * $pS)) -Stage ($script:L.StageExpand -f 0, '?')
    Expand-PageSections $doc ([ref]$secDone) ([ref]$secTotal) ($pB + 0.12 * $pS) (0.28 * $pS)
    $script:ProgSectionsText = ($script:L.ProgSections -f $secDone, $secTotal)
    if ($secDone -gt 0) {
        # المحتوى تغيّر بعد الفتح: أعد الإمساك بالمستند وانتظر اكتمال الرسم
        Wait-Human 500 900
        $doc2 = Get-PageDocument $hwnd 3
        if ($doc2) { $doc = $doc2 }
        Wait-PageStable $doc 3000
    }
    Update-Progress -Percent ([int]($pB + 0.45 * $pS)) -Stage $script:L.StageExtract
    [void](Merge-PageSnapshot $doc $title $merged $seenKeys)
    $script:ProgVideosText = ($script:L.ProgVideos -f $merged.Count)

    # 3) تمرير تدريجي للصفحة وكل قائمة داخلية (كقائمة الدروس الجانبية)
    #    مع الحصاد بعد كل خطوة — يلتقط المحتوى الكسول التحميل (Lazy Loading)
    Update-Progress -Percent ([int]($pB + 0.5 * $pS)) -Stage $script:L.StageScroll
    $areas = Get-ScrollableAreas $doc
    $aIdx = 0
    foreach ($sp in $areas) {
        $aIdx++
        foreach ($pct in @(20, 40, 60, 80, 100)) {
            try { $sp.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, $pct) } catch { break }
            Wait-Human 350 600
            DoEvents
            [void](Merge-PageSnapshot $doc $title $merged $seenKeys)
            $script:ProgVideosText = ($script:L.ProgVideos -f $merged.Count)
            Update-Progress -Percent ([int]($pB + $pS * (0.5 + 0.4 * ($aIdx / [Math]::Max(1, $areas.Count))))) -Stage $script:L.StageScroll
        }
        try { $sp.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 0) } catch { }
    }

    # 4) النسخ المباشر (Ctrl+A/Ctrl+C) كمصدر أساسي — يلتقط كل ما هو مرسوم على
    #    الصفحة فعلاً، ويتجاوز أي نقص في شجرة إمكانية الوصول (وهو ما يحدث مع
    #    تطبيقات React مثل بلانويا). يُدمج مع نتائج شجرة الوصول بلا تكرار.
    Update-Progress -Percent ([int]($pB + 0.9 * $pS)) -Stage $script:L.StageRetry
    $clipLines = Get-ClipboardPageLines $hwnd
    if ($clipLines.Count -gt 0) {
        [void](Merge-ParsedLines $clipLines $title $merged $seenKeys)
        $script:ProgVideosText = ($script:L.ProgVideos -f $merged.Count)
    }
    return ,$merged
}

# العملية الكاملة: إيجاد النافذة ← تنشيط ← قراءة الصفحة ← وإن كانت صفحة فهرس
# كورسات (بطاقات بلا دروس) تدخل الأداة إلى كل كورس وتقرأ منهجه ثم تعود
$script:ScreenReaderOn = $false
function Invoke-PageAnalysis([string]$url) {
    $script:CaptureBusy = $true
    try {
        Show-Progress
        Update-Progress -Percent 3 -Stage $script:L.StageFind
        $hwnd = Find-BrowserWindowByUrl $url
        if ($hwnd -eq [IntPtr]::Zero) {
            Complete-Progress $script:L.ErrNoWindow $false
            return
        }

        Update-Progress -Percent 8 -Stage $script:L.StageFocus
        if ([VideoTool.Win32]::GetForegroundWindow() -ne $hwnd) {
            [void][VideoTool.Win32]::SetForegroundWindow($hwnd)
            Start-Sleep -Milliseconds 450
        }
        $title = Get-CleanTitle $hwnd $url

        Update-Progress -Percent 12 -Stage $script:L.StageAttach
        # إيقاظ شجرة محتوى الصفحة (متصفحات Chromium/فايرفوكس تبنيها عند وجود قارئ شاشة)
        [VideoTool.Win32]::SetScreenReader($true)
        $script:ScreenReaderOn = $true
        $doc = Get-PageDocument $hwnd 15
        if (-not $doc) {
            # متصفحات الحماية (Xvast وأمثالها) تمنع قراءة المحتوى عمداً
            $isProtected = ([VideoTool.Win32]::TitleOf($hwnd) -match 'Xvast|SefinTech|Vasttec')
            if ($isProtected) { Complete-Progress $script:L.ErrProtected $false }
            else { Complete-Progress $script:L.ErrNoDoc $false }
            return
        }

        # قراءة الصفحة الملصوق رابطها
        $merged = Read-CurrentPage $hwnd $title 14 60

        # لم نجد دروساً تُذكر؟ قد تكون صفحة فهرس (لوحة تحكم/كتالوج) فيها
        # بطاقات كورسات — اجمع روابطها وادخل إلى كل كورس واقرأ منهجه
        $linksFound = 0
        $navBlocked = $false
        if ($merged.Count -le 2) {
            $doc = Get-PageDocument $hwnd 3
            $courseLinks = @()
            if ($doc) { $courseLinks = @(Get-CourseLinks $doc $url) }
            $linksFound = $courseLinks.Count
            if ($courseLinks.Count -gt 0) {
                $maxC = [Math]::Min($courseLinks.Count, 12)
                $all = New-Object System.Collections.Generic.List[object]
                $allKeys = New-Object 'System.Collections.Generic.HashSet[string]'
                foreach ($e in $merged) {
                    if ($allKeys.Add($e.Display + '|' + $e.Name + '|' + $e.Ticks)) { $all.Add($e) }
                }
                for ($ci = 0; $ci -lt $maxC; $ci++) {
                    $cu = $courseLinks[$ci].Url
                    $cName = $courseLinks[$ci].Name
                    $cB = 16 + 72 * ($ci / $maxC)
                    Update-Progress -Percent ([int]$cB) -Stage ($script:L.StageCourse -f ($ci + 1), $maxC)
                    if (-not (Navigate-BrowserTo $hwnd $cu)) { $navBlocked = $true; continue }
                    # اسم الكورس من بطاقته أوثق من عنوان التبويب (يبقى عاماً في تطبيقات SPA)
                    $cTitle = $cName
                    if (-not $cTitle -or $cTitle.Length -lt 4) { $cTitle = Get-CleanTitle $hwnd $cu }
                    $script:ProgSectionsText = ($script:L.ProgCourses -f ($ci + 1), $maxC)
                    $pageEntries = Read-CurrentPage $hwnd $cTitle $cB (72 / $maxC)
                    foreach ($e in $pageEntries) {
                        # اسم الكورس يسبق القسم في عمود "المجلد / القسم" وفي التقرير
                        if ($e.Section) { $e.Section = $cTitle + ' — ' + $e.Section }
                        else { $e.Section = $cTitle }
                        $e.Display = $e.Section
                        if ($allKeys.Add($e.Display + '|' + $e.Name + '|' + $e.Ticks)) { $all.Add($e) }
                    }
                    $script:ProgVideosText = ($script:L.ProgVideos -f $all.Count)
                }
                $merged = $all
                # العودة بمتصفحك إلى الصفحة التي بدأنا منها
                Update-Progress -Percent 90 -Stage $script:L.StageBack
                [void](Navigate-BrowserTo $hwnd $url)
            }
        }

        # النتائج النهائية
        Update-Progress -Percent 93 -Stage $script:L.StageParse
        if ($merged.Count -eq 0) {
            if ($navBlocked) { Complete-Progress $script:L.ErrNavBlocked $false }
            elseif ($linksFound -gt 0) { Complete-Progress ($script:L.ErrCoursesNoRead -f $linksFound) $false }
            else { Complete-Progress $script:L.CaptureNoneIndex $false }
            return
        }
        $n = 0
        foreach ($e in $merged) {
            $n++
            $e.Key = 'page:' + $url + ':' + $n + ':' + $e.Name
            if ($e.Watched) { $e.Name = $e.Name + '  ✓' }
        }
        $script:ProgVideosText = ($script:L.ProgVideos -f $merged.Count)
        Add-Entries $merged
        Complete-Progress ($script:L.CaptureDone -f $merged.Count) $true
        Activate-Window
        Show-CourseReport $merged $title
    } catch {
        Complete-Progress ($script:L.WebError -f $_.Exception.Message) $false
    } finally {
        if ($script:ScreenReaderOn) {
            [VideoTool.Win32]::SetScreenReader($false)
            $script:ScreenReaderOn = $false
        }
        $script:CaptureBusy = $false
    }
}

# ================= التقرير الإحصائي للكورس =================
# $items: عناصر تحمل Name و Ticks و Section و Watched
function Show-CourseReport($items, [string]$title) {
    $valid = @($items | Where-Object { [long]$_.Ticks -gt 0 })
    if ($valid.Count -eq 0) {
        Set-Status $script:L.RptNoData
        [System.Media.SystemSounds]::Exclamation.Play()
        return
    }
    $totalTicks = [long]0
    $longest = $valid[0]
    $shortest = $valid[0]
    $watchedCount = 0
    $secOrder = New-Object System.Collections.Generic.List[string]
    $secCount = @{}
    $secTicks = @{}
    foreach ($it in $valid) {
        $tk = [long]$it.Ticks
        $totalTicks += $tk
        if ($tk -gt [long]$longest.Ticks)  { $longest = $it }
        if ($tk -lt [long]$shortest.Ticks) { $shortest = $it }
        if ($it.ContainsKey('Watched') -and $it.Watched) { $watchedCount++ }
        $s = ''
        if ($it.ContainsKey('Section') -and $it.Section) { $s = [string]$it.Section }
        if (-not $s) { $s = $script:L.SecNone }
        if (-not $secCount.ContainsKey($s)) { $secOrder.Add($s); $secCount[$s] = 0; $secTicks[$s] = [long]0 }
        $secCount[$s] = $secCount[$s] + 1
        $secTicks[$s] = $secTicks[$s] + $tk
    }
    $total = [TimeSpan]::FromTicks($totalTicks)
    $avg = [TimeSpan]::FromTicks([long]($totalTicks / $valid.Count))
    $parts = @()
    if ([int][Math]::Floor($total.TotalDays) -gt 0) { $parts += ('{0} {1}' -f [int][Math]::Floor($total.TotalDays), $script:L.UnitDay) }
    if ($total.Hours -gt 0)   { $parts += ('{0} {1}' -f $total.Hours, $script:L.UnitHour) }
    if ($total.Minutes -gt 0) { $parts += ('{0} {1}' -f $total.Minutes, $script:L.UnitMin) }
    $parts += ('{0} {1}' -f $total.Seconds, $script:L.UnitSec)

    $sb = New-Object System.Text.StringBuilder
    [void]$sb.AppendLine($title)
    [void]$sb.AppendLine(('=' * 40))
    [void]$sb.AppendLine(($script:L.RptVideos -f $valid.Count))
    [void]$sb.AppendLine(($script:L.RptDur -f (Format-Duration $total), ($parts -join $script:L.JoinWord)))
    [void]$sb.AppendLine(($script:L.RptSecs -f $secOrder.Count))
    [void]$sb.AppendLine(($script:L.RptAvg -f (Format-Duration $avg)))
    [void]$sb.AppendLine(($script:L.RptLongest -f $longest.Name, (Format-Duration ([TimeSpan]::FromTicks([long]$longest.Ticks)))))
    [void]$sb.AppendLine(($script:L.RptShortest -f $shortest.Name, (Format-Duration ([TimeSpan]::FromTicks([long]$shortest.Ticks)))))
    if ($watchedCount -gt 0) {
        [void]$sb.AppendLine(($script:L.RptWatched -f $watchedCount, $valid.Count))
    }
    [void]$sb.AppendLine()
    [void]$sb.AppendLine($script:L.RptPerSec)
    foreach ($s in $secOrder) {
        [void]$sb.AppendLine('  • ' + ($script:L.RptSecLine -f $s, $secCount[$s], (Format-Duration ([TimeSpan]::FromTicks($secTicks[$s])))))
    }
    $report = ($sb.ToString() -replace "(?<!`r)`n", "`r`n")

    $t = $script:WTheme[$script:ThemeName]
    $flow = 'LeftToRight'
    if ($script:Lang -eq 'ar') { $flow = 'RightToLeft' }

    $xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="__TITLE__" Height="560" Width="620" WindowStartupLocation="CenterOwner"
        ResizeMode="CanResize" FlowDirection="__FLOW__" FontFamily="Segoe UI" FontSize="13"
        Background="__WINDOW__" TextOptions.TextFormattingMode="Display">
  <DockPanel LastChildFill="True">
    <Border DockPanel.Dock="Bottom" Background="__BAR__" Padding="10"
            BorderBrush="__BORDER__" BorderThickness="0,1,0,0">
      <StackPanel Orientation="Horizontal" HorizontalAlignment="Right">
        <Button x:Name="btnCopy" Height="34" MinWidth="150" Margin="0,0,8,0" Cursor="Hand"
                Foreground="__ACCENTTEXT__">
          <Button.Template>
            <ControlTemplate TargetType="Button">
              <Border x:Name="b" CornerRadius="8" Background="__ACCENT__">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <ControlTemplate.Triggers>
                <Trigger Property="IsMouseOver" Value="True">
                  <Setter TargetName="b" Property="Background" Value="__ACCENTHOVER__"/>
                </Trigger>
              </ControlTemplate.Triggers>
            </ControlTemplate>
          </Button.Template>
        </Button>
        <Button x:Name="btnClose" Height="34" MinWidth="100" Cursor="Hand" Foreground="__TEXT__">
          <Button.Template>
            <ControlTemplate TargetType="Button">
              <Border x:Name="b" CornerRadius="8" Background="__BTN__"
                      BorderBrush="__BTNBORDER__" BorderThickness="1">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <ControlTemplate.Triggers>
                <Trigger Property="IsMouseOver" Value="True">
                  <Setter TargetName="b" Property="Background" Value="__BTNHOVER__"/>
                </Trigger>
              </ControlTemplate.Triggers>
            </ControlTemplate>
          </Button.Template>
        </Button>
      </StackPanel>
    </Border>
    <Border Padding="14" Background="__SURFACE__">
      <TextBox x:Name="tb" IsReadOnly="True" TextWrapping="NoWrap"
               VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Auto"
               BorderThickness="0" Background="Transparent" Foreground="__TEXT__"
               FontFamily="Consolas" FontSize="14" IsInactiveSelectionHighlightEnabled="True"/>
    </Border>
  </DockPanel>
</Window>
'@
    $map = @{
        '__TITLE__' = ($script:L.RptTitle -replace '"', "'"); '__FLOW__' = $flow
        '__WINDOW__' = $t.Window; '__BAR__' = $t.Bar; '__BORDER__' = $t.Border
        '__SURFACE__' = $t.Surface; '__TEXT__' = $t.Text
        '__ACCENT__' = $t.Accent; '__ACCENTHOVER__' = $t.AccentHover; '__ACCENTTEXT__' = $t.AccentText
        '__BTN__' = $t.Btn; '__BTNHOVER__' = $t.BtnHover; '__BTNBORDER__' = $t.BtnBorder
    }
    foreach ($k in $map.Keys) { $xaml = $xaml.Replace($k, $map[$k]) }

    $dlg = [System.Windows.Markup.XamlReader]::Parse($xaml)
    $tb = $dlg.FindName('tb')
    $btnCopy = $dlg.FindName('btnCopy')
    $btnClose = $dlg.FindName('btnClose')
    $tb.Text = $report
    $tb.FlowDirection = 'LeftToRight'
    $btnCopy.Content = $script:L.RptCopy
    $btnClose.Content = $script:L.RptClose
    $btnCopy.Add_Click({
        try { [System.Windows.Forms.Clipboard]::SetText($tb.Text); $btnCopy.Content = $script:L.RptCopied } catch { }
    }.GetNewClosure())
    $btnClose.Add_Click({ $dlg.Close() }.GetNewClosure())
    $dlg.Owner = $window
    [void]$dlg.ShowDialog()
}

function Add-PathFromTextBox {
    if ($script:CaptureBusy) { return }
    $p = $txtPath.Text.Trim().Trim('"').Trim()
    if (-not $p) { return }
    if ($p -match '^https?://') {
        Add-WebUrl $p
        $txtPath.Clear()
    } elseif (Test-Path -LiteralPath $p) {
        Add-Paths @($p)
        $txtPath.Clear()
    } else {
        Set-Status ($script:L.NotFound -f $p)
        [System.Media.SystemSounds]::Exclamation.Play()
    }
}

function Remove-SelectedItems {
    if ($dataGrid.SelectedItems.Count -eq 0) { return }
    $script:SuspendEvents = $true
    foreach ($item in @($dataGrid.SelectedItems)) {
        [void]$script:AddedPaths.Remove([string]$item.Key)
        [void]$script:Items.Remove($item)
    }
    Update-Numbers
    $script:SuspendEvents = $false
    Update-Totals
}

# ================= الثيم (الإضاءة الصباحية / الليلية) =================
function Save-Settings {
    try { Set-Content -Path $script:SettingsFile -Value @($script:Lang, $script:ThemeName) -Encoding ASCII } catch { }
}

function Apply-Theme {
    $t = $script:WTheme[$script:ThemeName]
    # نبني قاموس فُرَش حقيقياً عبر XAML (تفادياً لتغليف PowerShell للكائنات في PSObject)
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('<ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">')
    foreach ($k in $t.Keys) {
        [void]$sb.Append(('<SolidColorBrush x:Key="{0}" Color="{1}"/>' -f $k, $t[$k]))
    }
    [void]$sb.Append('</ResourceDictionary>')
    $rd = [System.Windows.Markup.XamlReader]::Parse($sb.ToString())
    $window.Resources.MergedDictionaries.Clear()
    [void]$window.Resources.MergedDictionaries.Add($rd)

    # أيقونات Segoe MDL2: قمر (E708) في الوضع الفاتح للانتقال للداكن، وشمس (E706) في الداكن
    if ($script:ThemeName -eq 'light') { $btnTheme.Content = [string][char]0xE708 }
    else { $btnTheme.Content = [string][char]0xE706 }

    # شريط عنوان النافذة داكن في الوضع الليلي
    try {
        $h = (New-Object System.Windows.Interop.WindowInteropHelper $window).Handle
        [DwmHelper]::SetDark($h, ($script:ThemeName -eq 'dark'))
    } catch { }

    Save-Settings
}

# ================= تبديل اللغة =================
function Apply-Language {
    $script:L = $script:Strings[$script:Lang]
    $isAr = ($script:Lang -eq 'ar')
    if ($isAr) { $window.FlowDirection = 'RightToLeft' } else { $window.FlowDirection = 'LeftToRight' }
    $txtPath.FlowDirection = 'LeftToRight'

    $window.Title         = $script:L.Title
    $btnAddFolder.Content = $script:L.AddFolder
    $btnAddFiles.Content  = $script:L.AddFiles
    $chkSubdirs.Content   = $script:L.IncludeSub
    $btnRemove.Content    = $script:L.RemoveSel
    $btnClear.Content     = $script:L.ClearAll
    $btnReport.Content    = $script:L.RptBtn
    $btnLang.Content      = $script:L.LangBtn
    $lblPath.Text         = $script:L.PasteLabel
    $btnGo.Content        = $script:L.AddPath
    $btnTheme.ToolTip     = $script:L.ThemeTip

    $colNum.Header    = $script:L.ColNum
    $colName.Header   = $script:L.ColName
    $colDur.Header    = $script:L.ColDur
    $colSize.Header   = $script:L.ColSize
    $colFolder.Header = $script:L.ColFolder

    foreach ($item in $script:Items) {
        if ([long]$item.Ticks -le 0) { $item.DurationText = $script:L.Unknown }
    }

    Update-Totals
    Set-Status $script:L.Ready
    Save-Settings
}

# ================= الأحداث =================
$dataGrid.Add_PreviewKeyDown({ param($s, $e)
    if ($e.Key -eq 'Delete') { $e.Handled = $true; Remove-SelectedItems }
})

$btnAddFolder.Add_Click({
    $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
    $dlg.Description = $script:L.DlgFolder
    if ($dlg.ShowDialog() -eq 'OK') { Add-Paths @($dlg.SelectedPath) }
})

$btnAddFiles.Add_Click({
    $dlg = New-Object System.Windows.Forms.OpenFileDialog
    $dlg.Multiselect = $true
    $exts = ($script:VideoExtensions | ForEach-Object { "*$_" }) -join ';'
    $dlg.Filter = ('{0}|{1}|{2}|*.*' -f $script:L.FilterVid, $exts, $script:L.FilterAll)
    $dlg.Title = $script:L.DlgFiles
    if ($dlg.ShowDialog() -eq 'OK') { Add-Paths $dlg.FileNames }
})

$btnGo.Add_Click({ Add-PathFromTextBox })
$script:CaptureBusy = $false
$txtPath.Add_KeyDown({ param($s, $e)
    if ($e.Key -eq 'Return') { $e.Handled = $true; Add-PathFromTextBox }
})

$btnRemove.Add_Click({ Remove-SelectedItems })

# تقرير إحصائي عن العناصر المؤشَّرة ✓ فقط
$btnReport.Add_Click({
    $items = New-Object System.Collections.Generic.List[object]
    foreach ($item in $script:Items) {
        if (-not $item.IsChecked) { continue }
        $sec = [string]$item.CourseSection
        if (-not $sec) { $sec = [string]$item.Section }
        $items.Add(@{ Name = $item.Name; Ticks = [long]$item.Ticks; Section = $sec; Watched = [bool]$item.Watched })
    }
    Show-CourseReport $items $script:L.Title
})

$btnClear.Add_Click({
    $script:SuspendEvents = $true
    $script:Items.Clear()
    $script:AddedPaths.Clear()
    $script:SuspendEvents = $false
    Update-Totals
    Set-Status $script:L.Ready
})

$btnLang.Add_Click({
    if ($script:Lang -eq 'ar') { $script:Lang = 'en' } else { $script:Lang = 'ar' }
    Apply-Language
})

$btnTheme.Add_Click({
    if ($script:ThemeName -eq 'light') { $script:ThemeName = 'dark' } else { $script:ThemeName = 'light' }
    Apply-Theme
})

# السحب والإفلات
$window.Add_DragOver({ param($s, $e)
    if ($e.Data.GetDataPresent([System.Windows.DataFormats]::FileDrop)) {
        $e.Effects = [System.Windows.DragDropEffects]::Copy
    } else {
        $e.Effects = [System.Windows.DragDropEffects]::None
    }
    $e.Handled = $true
})
$window.Add_Drop({ param($s, $e)
    if ($e.Data.GetDataPresent([System.Windows.DataFormats]::FileDrop)) {
        $paths = $e.Data.GetData([System.Windows.DataFormats]::FileDrop)
        Add-Paths $paths
    }
})

# ضبط شريط العنوان الداكن فور توفّر مقبض النافذة
$window.Add_SourceInitialized({
    try {
        $h = (New-Object System.Windows.Interop.WindowInteropHelper $window).Handle
        [DwmHelper]::SetDark($h, ($script:ThemeName -eq 'dark'))
    } catch { }
})

Apply-Theme
Apply-Language

# مسح تلقائي عند تمرير رابط عبر سطر الأوامر (-Url)
$script:AutoRan = $false
if ($Url) {
    $window.Add_ContentRendered({
        if ($script:AutoRan) { return }
        $script:AutoRan = $true
        $window.Dispatcher.BeginInvoke([Action]{
            try { $txtPath.Text = $Url; Add-WebUrl $Url }
            catch { Set-Status ('تعذّر المسح التلقائي: ' + $_.Exception.Message) }
        }, [System.Windows.Threading.DispatcherPriority]::Background) | Out-Null
    })
}

[void]$window.ShowDialog()
