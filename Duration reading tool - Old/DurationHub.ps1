# -*- coding: utf-8 -*-
# ============================================================================
#  محرّك مدد الكورسات — الواجهة الموحّدة (Control Center)
#  تجمع كل طرق استخدام الأداة في نافذة واحدة:
#    • منصّات تعرض المدد  → إضافة كروم / لصق في Console  (CourseExtractor.v3.js)
#    • منصّات تُخفي المدد  → سكربت بايثون               (course_duration.py)
#    • التقارير الناتجة    → عرض/فتح مجلد reports
#    • أدوات إضافية        → الأداة الكلاسيكية (VideoDurationTool.ps1)
#  يجب تشغيله بـ  powershell -STA  (يفعله الملف الدفعي المرافق).
# ============================================================================

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

# شريط عنوان داكن في الوضع الليلي (اختياري — يُتجاهل إن فشل)
try {
    Add-Type -Namespace Native -Name Dwm -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("dwmapi.dll")]
public static extern int DwmSetWindowAttribute(System.IntPtr hwnd, int attr, ref int val, int size);
'@ -ErrorAction SilentlyContinue
} catch { }

# ------------------------------------------------------------------ المسارات
$script:Root       = $PSScriptRoot
$script:SettingsF  = Join-Path $script:Root 'settings.txt'
$script:Engine     = Join-Path $script:Root 'CourseExtractor.v3.js'
$script:PyScript   = Join-Path $script:Root 'course_duration.py'
$script:ExtFolder  = Join-Path $script:Root 'إضافة-الكروم'
$script:ReportsDir = Join-Path $script:Root 'reports'
$script:Classic    = Join-Path $script:Root 'VideoDurationTool.ps1'

# ------------------------------------------------------------------ الإعدادات
$script:Lang      = 'ar'
$script:ThemeName = 'dark'
if (Test-Path $script:SettingsF) {
    $lines = @(Get-Content $script:SettingsF -ErrorAction SilentlyContinue)
    if ($lines.Count -ge 1 -and $lines[0] -eq 'en')   { $script:Lang = 'en' }
    if ($lines.Count -ge 2 -and $lines[1] -eq 'light') { $script:ThemeName = 'light' }
}
function Save-Settings {
    try { Set-Content -Path $script:SettingsF -Value @($script:Lang, $script:ThemeName) -Encoding ASCII } catch { }
}

# ------------------------------------------------------------------ النصوص
$script:Strings = @{
    ar = @{
        WinTitle   = 'محرّك مدد الكورسات — الواجهة الموحّدة'
        Title      = 'محرّك مدد الكورسات'
        Subtitle   = 'واجهة واحدة لحساب أقسام أي دورة وعدد فيديوهاتها ومدة كل فيديو والمدة الكلية'
        LangBtn    = 'English'
        NavHome    = 'الرئيسية'
        NavBrowser = 'منصّات تعرض المدد'
        NavHidden  = 'منصّات تُخفي المدد'
        NavReports = 'التقارير'
        NavExtra   = 'أدوات إضافية'

        HomeH      = 'أهلاً بك'
        HomeIntro  = 'هذه الأداة تحسب لأي دورة أنت مشترك فيها ومسجّل دخولك: اسم الدورة، الأقسام وترتيبها، عدد الدروس، مدة كل فيديو، مجموع كل قسم، والمدة الكلية. تقرأ فقط ما هو ظاهر لك داخل جلستك الشرعية.'
        HomeQ      = 'أي طريقة تناسب منصّتك؟'
        Card1T     = '① منصّتي تعرض مدة كل فيديو داخل الصفحة'
        Card1D     = 'مثل: Blanoia · Udemy · Teachable · Thinkific وأغلب المنصّات. تُقرأ المدد مباشرةً من صفحتك عبر متصفّحك (أسرع وأدقّ).'
        Card1Btn   = 'اذهب لطريقة المتصفّح ◀'
        Card2T     = '② منصّتي لا تعرض المدد أو الفيديو محمي'
        Card2D     = 'مثل: H2 Academy وأي منصّة Tutor LMS مع فيديو Bunny / DRM-X. تُقاس المدة من بيانات ملف الفيديو نفسه دون تشغيله.'
        Card2Btn   = 'اذهب لطريقة H2 / Tutor ◀'
        HomeEthics = 'قيد أخلاقي: الأداة لا تتجاوز أي مصادقة ولا تكسر حماية — تقرأ فقط المحتوى المتاح لك بعد تسجيل دخولك.'

        BrH        = 'منصّات تعرض المدد — عبر متصفّحك'
        BrIntro    = 'المحرّك (CourseExtractor.v3.js) يعمل داخل صفحتك المسجّل دخولها، فيحلّ المصادقة وصفحات الـSPA وواجهات الـAPI المؤمّنة دفعةً واحدة. اختر إحدى الطريقتين:'
        BrAT       = 'الطريقة (أ): إضافة كروم — ضغطة واحدة (موصى بها)'
        BrAD       = "تُثبّتها مرّة واحدة، وبعدها على أي صفحة كورس تضغط أيقونتها فيبدأ التحليل تلقائياً.`n`n1) افتح  chrome://extensions  وفعّل «وضع المطوّر».`n2) اضغط «تحميل غير محزوم» واختر مجلد الإضافة (بالأسفل).`n3) على أي صفحة كورس اضغط أيقونة الإضافة."
        BrExtBtn   = 'فتح مجلد الإضافة'
        BrUrlBtn   = 'نسخ عنوان صفحة الإضافات'
        BrBT       = 'الطريقة (ب): لصق في Console — بلا تثبيت'
        BrBD       = "1) اضغط الزر بالأسفل لنسخ المحرّك إلى الحافظة.`n2) في صفحة الكورس: F12 ← تبويب Console.`n3) أول مرّة فقط: اكتب  allow pasting  ثم Enter.`n4) الصق (Ctrl+V) ثم Enter — تظهر لوحة زرقاء أعلى اليمين."
        BrCopyBtn  = 'نسخ المحرّك إلى الحافظة'
        BrTip      = 'داخل اللوحة الزرقاء: «قراءة هذه الصفحة» للكورس الحالي، أو «كل كورسات المنصّة» لجرد المنصّة كاملةً، ثم نسخ/تنزيل CSV أو JSON.'

        HdH        = 'منصّات تُخفي المدد (H2 / Tutor)'
        HdIntro    = 'يقيس مدة كل فيديو من بياناته الوصفية (HLS / صندوق mvhd) دون تشغيله، ويستعير جلسة دخولك من متصفّحك. الصق رابط صفحة الكورس ثم اضغط «احسب المدد».'
        HdUrl      = 'رابط صفحة الكورس:'
        HdPaste    = 'لصق'
        HdAnalyze  = '▶ احسب المدد'
        HdOpenRep  = 'فتح مجلد التقارير'
        HdNote     = 'يتطلّب Python وتسجيل الدخول في أحد المتصفّحات (Xvast / Chrome / Edge / Brave). عند الانتهاء يُفتح تقرير HTML تلقائياً.'
        PyOK       = 'Python متاح ✓  ({0})'
        PyNo       = '⚠ لم يُعثر على Python — ثبّته من python.org ثم أعد فتح الأداة.'
        BadUrl     = 'الصق رابطاً صحيحاً يبدأ بـ http'
        Running    = 'جاري التحليل... (لا تغلق النافذة)'
        DoneOK     = 'اكتمل التحليل ✓ — التقرير في مجلد reports'
        DoneErr    = 'انتهى التحليل برمز خطأ {0} — راجع السجل أعلاه'
        NoPyRun    = 'تعذّر التشغيل: Python غير متاح'

        RpH        = 'التقارير الناتجة'
        RpIntro    = 'كل التحاليل تُحفظ هنا (CSV للبيانات، HTML للعرض). انقر مزدوجاً لفتح تقرير.'
        RpRefresh  = '⟳ تحديث'
        RpOpen     = 'فتح المحدد'
        RpFolder   = 'فتح المجلد'
        RpEmpty    = '(لا توجد تقارير بعد)'

        ExH        = 'أدوات إضافية'
        ExClT      = 'الأداة الكلاسيكية — ملفات محلية / يوتيوب / قراءة نافذة المتصفّح'
        ExClD      = 'واجهة WPF منفصلة لحساب مدد ملفات فيديو على جهازك، أو قوائم يوتيوب، أو قراءة قائمة دروس ظاهرة في نافذة متصفّح عادية عبر UI Automation.'
        ExClBtn    = '▶ تشغيل الأداة الكلاسيكية'
        ExProjBtn  = 'فتح مجلد المشروع'
        ExFooter   = 'محرّك مدد الكورسات · واجهة موحّدة · يعمل محلياً بالكامل'
        Ready      = 'جاهز'
        ThemeTip   = 'تبديل الوضع الليلي / النهاري'
        Copied     = 'تم النسخ إلى الحافظة ✓'
        CopiedUrl  = 'تم نسخ  chrome://extensions  ✓'
        Opened     = 'تم الفتح'
        NoFile     = 'الملف غير موجود: {0}'
    }
    en = @{
        WinTitle   = 'Course Duration Engine — Unified Hub'
        Title      = 'Course Duration Engine'
        Subtitle   = 'One interface to compute any course''s sections, video count, per-video and total duration'
        LangBtn    = 'العربية'
        NavHome    = 'Home'
        NavBrowser = 'Durations shown'
        NavHidden  = 'Durations hidden'
        NavReports = 'Reports'
        NavExtra   = 'Extra tools'

        HomeH      = 'Welcome'
        HomeIntro  = 'This tool computes, for any course you are enrolled in and logged into: title, sections and order, lesson count, per-video duration, section totals, and grand total. It reads only what is visible inside your own authenticated session.'
        HomeQ      = 'Which method fits your platform?'
        Card1T     = '① My platform shows each video''s duration on the page'
        Card1D     = 'e.g. Blanoia · Udemy · Teachable · Thinkific and most platforms. Durations are read directly from your page via your browser (fastest & most accurate).'
        Card1Btn   = 'Go to the browser method ▶'
        Card2T     = '② My platform hides durations or the video is protected'
        Card2D     = 'e.g. H2 Academy and any Tutor LMS with Bunny / DRM-X video. Duration is measured from the video file''s metadata without playing it.'
        Card2Btn   = 'Go to the H2 / Tutor method ▶'
        HomeEthics = 'Ethical limit: the tool never bypasses authentication or breaks protection — it reads only content available to you after you log in.'

        BrH        = 'Platforms that show durations — via your browser'
        BrIntro    = 'The engine (CourseExtractor.v3.js) runs inside your logged-in page, solving auth, SPA rendering and secured APIs at once. Pick one of the two methods:'
        BrAT       = 'Method (A): Chrome extension — one click (recommended)'
        BrAD       = "Install once, then click its icon on any course page and analysis starts automatically.`n`n1) Open  chrome://extensions  and enable Developer mode.`n2) Click ""Load unpacked"" and pick the extension folder (below).`n3) On any course page click the extension icon."
        BrExtBtn   = 'Open extension folder'
        BrUrlBtn   = 'Copy extensions page address'
        BrBT       = 'Method (B): paste in Console — no install'
        BrBD       = "1) Click the button below to copy the engine to the clipboard.`n2) On the course page: F12 ← Console tab.`n3) First time only: type  allow pasting  then Enter.`n4) Paste (Ctrl+V) then Enter — a blue panel appears top-right."
        BrCopyBtn  = 'Copy engine to clipboard'
        BrTip      = 'Inside the blue panel: "Read this page" for the current course, or "Whole platform" to inventory everything, then copy/download CSV or JSON.'

        HdH        = 'Platforms that hide durations (H2 / Tutor)'
        HdIntro    = 'Measures each video''s duration from its metadata (HLS / mvhd box) without playing it, borrowing your login session from your browser. Paste the course page URL then click "Analyze".'
        HdUrl      = 'Course page URL:'
        HdPaste    = 'Paste'
        HdAnalyze  = '▶ Analyze'
        HdOpenRep  = 'Open reports folder'
        HdNote     = 'Requires Python and being logged into a browser (Xvast / Chrome / Edge / Brave). An HTML report opens automatically when done.'
        PyOK       = 'Python available ✓  ({0})'
        PyNo       = '⚠ Python not found — install it from python.org then reopen the tool.'
        BadUrl     = 'Paste a valid URL starting with http'
        Running    = 'Analyzing... (do not close the window)'
        DoneOK     = 'Analysis complete ✓ — report is in the reports folder'
        DoneErr    = 'Analysis exited with error code {0} — check the log above'
        NoPyRun    = 'Cannot run: Python is not available'

        RpH        = 'Generated reports'
        RpIntro    = 'Every analysis is saved here (CSV for data, HTML for viewing). Double-click to open a report.'
        RpRefresh  = '⟳ Refresh'
        RpOpen     = 'Open selected'
        RpFolder   = 'Open folder'
        RpEmpty    = '(No reports yet)'

        ExH        = 'Extra tools'
        ExClT      = 'Classic tool — local files / YouTube / read browser window'
        ExClD      = 'A separate WPF interface to compute durations of local video files, YouTube playlists, or read a visible lesson list from an ordinary browser window via UI Automation.'
        ExClBtn    = '▶ Launch classic tool'
        ExProjBtn  = 'Open project folder'
        ExFooter   = 'Course Duration Engine · Unified hub · Runs fully locally'
        Ready      = 'Ready'
        ThemeTip   = 'Toggle dark / light mode'
        Copied     = 'Copied to clipboard ✓'
        CopiedUrl  = 'Copied  chrome://extensions  ✓'
        Opened     = 'Opened'
        NoFile     = 'File not found: {0}'
    }
}
$script:L = $script:Strings[$script:Lang]

# ------------------------------------------------------------------ ألوان الثيم
$script:WTheme = @{
    light = @{ Window='#F4F6FB'; Surface='#FFFFFF'; Bar='#FFFFFF'; Nav='#EEF2F9'; NavActive='#DCE6FA'; Text='#1A2233'; Sub='#5B6472'; Muted='#8C94A0'; Heading='#12203A'; Accent='#2563EB'; AccentHover='#1D4ED8'; AccentText='#FFFFFF'; Btn='#FFFFFF'; BtnHover='#E7EEF9'; BtnBorder='#CDD5E2'; Border='#E2E8F1'; Ok='#16A34A'; Warn='#B45309'; LogBg='#0F1420'; LogText='#D6E2F0'; Chip='#EAF1FF'; ChipText='#2455C4' }
    dark  = @{ Window='#0F141C'; Surface='#1A2130'; Bar='#161C28'; Nav='#141A26'; NavActive='#26344E'; Text='#E8ECF4'; Sub='#9CA6B4'; Muted='#6E7887'; Heading='#DCE6F5'; Accent='#3B82F6'; AccentHover='#60A5FA'; AccentText='#FFFFFF'; Btn='#262F41'; BtnHover='#323E54'; BtnBorder='#37435A'; Border='#2A3446'; Ok='#4ADE80'; Warn='#FBBF24'; LogBg='#0B0F16'; LogText='#CFE0F0'; Chip='#1E2A44'; ChipText='#93C5FD' }
}

# ------------------------------------------------------------------ XAML
$script:Xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="Course Duration" Height="700" Width="1000" MinWidth="840" MinHeight="560"
        WindowStartupLocation="CenterScreen"
        FontFamily="Segoe UI" FontSize="13" Background="{DynamicResource Window}"
        TextOptions.TextFormattingMode="Display">
  <Window.Resources>
    <Style x:Key="H1" TargetType="TextBlock">
      <Setter Property="FontSize" Value="20"/><Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Foreground" Value="{DynamicResource Heading}"/><Setter Property="TextWrapping" Value="Wrap"/>
      <Setter Property="Margin" Value="0,0,0,10"/>
    </Style>
    <Style x:Key="H2" TargetType="TextBlock">
      <Setter Property="FontSize" Value="15"/><Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Foreground" Value="{DynamicResource Text}"/><Setter Property="TextWrapping" Value="Wrap"/>
      <Setter Property="Margin" Value="0,0,0,6"/>
    </Style>
    <Style x:Key="Body" TargetType="TextBlock">
      <Setter Property="FontSize" Value="13"/><Setter Property="Foreground" Value="{DynamicResource Sub}"/>
      <Setter Property="TextWrapping" Value="Wrap"/><Setter Property="LineHeight" Value="22"/>
    </Style>
    <Style x:Key="Card" TargetType="Border">
      <Setter Property="Background" Value="{DynamicResource Surface}"/>
      <Setter Property="BorderBrush" Value="{DynamicResource Border}"/>
      <Setter Property="BorderThickness" Value="1"/>
      <Setter Property="CornerRadius" Value="12"/>
      <Setter Property="Padding" Value="18"/>
      <Setter Property="Margin" Value="0,0,0,14"/>
    </Style>
    <Style x:Key="Primary" TargetType="Button">
      <Setter Property="Foreground" Value="{DynamicResource AccentText}"/>
      <Setter Property="FontSize" Value="13"/><Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Margin" Value="0,8,0,0"/><Setter Property="HorizontalAlignment" Value="Left"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="b" CornerRadius="8" Background="{DynamicResource Accent}" Padding="16,9">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="{DynamicResource AccentHover}"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="b" Property="Opacity" Value="0.45"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="Ghost" TargetType="Button">
      <Setter Property="Foreground" Value="{DynamicResource Text}"/>
      <Setter Property="FontSize" Value="13"/><Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Margin" Value="0,8,8,0"/><Setter Property="HorizontalAlignment" Value="Left"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="b" CornerRadius="8" Background="{DynamicResource Btn}" BorderBrush="{DynamicResource BtnBorder}" BorderThickness="1" Padding="14,8">
              <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="{DynamicResource BtnHover}"/></Trigger>
              <Trigger Property="IsEnabled" Value="False"><Setter TargetName="b" Property="Opacity" Value="0.45"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="NavItem" TargetType="Button">
      <Setter Property="Foreground" Value="{DynamicResource Sub}"/>
      <Setter Property="FontSize" Value="14"/><Setter Property="Cursor" Value="Hand"/>
      <Setter Property="HorizontalContentAlignment" Value="Left"/>
      <Setter Property="Margin" Value="10,3,10,3"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Border x:Name="b" CornerRadius="9" Background="Transparent" Padding="14,11">
              <ContentPresenter HorizontalAlignment="Left" VerticalAlignment="Center"/>
            </Border>
            <ControlTemplate.Triggers>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="{DynamicResource NavActive}"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>

  <Grid>
    <Grid.RowDefinitions>
      <RowDefinition Height="Auto"/>
      <RowDefinition Height="*"/>
      <RowDefinition Height="Auto"/>
    </Grid.RowDefinitions>

    <!-- الرأس -->
    <Border Grid.Row="0" Background="{DynamicResource Bar}" BorderBrush="{DynamicResource Border}" BorderThickness="0,0,0,1" Padding="20,14">
      <DockPanel>
        <StackPanel DockPanel.Dock="Right" Orientation="Horizontal" VerticalAlignment="Center">
          <Button x:Name="btnLang" Style="{StaticResource Ghost}" Margin="8,0,0,0" Content="English"/>
          <Button x:Name="btnTheme" Style="{StaticResource Ghost}" Margin="8,0,0,0" FontFamily="Segoe MDL2 Assets" FontSize="15" Content="&#xE706;"/>
        </StackPanel>
        <StackPanel VerticalAlignment="Center">
          <TextBlock x:Name="lblTitle" FontSize="21" FontWeight="Bold" Foreground="{DynamicResource Heading}"/>
          <TextBlock x:Name="lblSubtitle" FontSize="12.5" Foreground="{DynamicResource Sub}" Margin="0,3,0,0" TextWrapping="Wrap"/>
        </StackPanel>
      </DockPanel>
    </Border>

    <!-- الجسم: شريط تنقّل + محتوى -->
    <Grid Grid.Row="1">
      <Grid.ColumnDefinitions>
        <ColumnDefinition Width="216"/>
        <ColumnDefinition Width="*"/>
      </Grid.ColumnDefinitions>

      <Border Grid.Column="0" Background="{DynamicResource Nav}" BorderBrush="{DynamicResource Border}" BorderThickness="0,0,1,0">
        <StackPanel Margin="0,14,0,0">
          <Button x:Name="navHome"    Style="{StaticResource NavItem}"/>
          <Button x:Name="navBrowser" Style="{StaticResource NavItem}"/>
          <Button x:Name="navHidden"  Style="{StaticResource NavItem}"/>
          <Button x:Name="navReports" Style="{StaticResource NavItem}"/>
          <Button x:Name="navExtra"   Style="{StaticResource NavItem}"/>
        </StackPanel>
      </Border>

      <Grid Grid.Column="1">
        <!-- الرئيسية -->
        <ScrollViewer x:Name="panHome" VerticalScrollBarVisibility="Auto">
          <StackPanel Margin="26,22,26,22">
            <TextBlock x:Name="homeH" Style="{StaticResource H1}"/>
            <TextBlock x:Name="homeIntro" Style="{StaticResource Body}" Margin="0,0,0,18"/>
            <TextBlock x:Name="homeQ" Style="{StaticResource H2}" FontSize="16" Margin="0,0,0,10"/>
            <Border Style="{StaticResource Card}">
              <StackPanel>
                <TextBlock x:Name="card1T" Style="{StaticResource H2}"/>
                <TextBlock x:Name="card1D" Style="{StaticResource Body}"/>
                <Button x:Name="btnGoBrowser" Style="{StaticResource Primary}"/>
              </StackPanel>
            </Border>
            <Border Style="{StaticResource Card}">
              <StackPanel>
                <TextBlock x:Name="card2T" Style="{StaticResource H2}"/>
                <TextBlock x:Name="card2D" Style="{StaticResource Body}"/>
                <Button x:Name="btnGoHidden" Style="{StaticResource Primary}"/>
              </StackPanel>
            </Border>
            <Border CornerRadius="10" Background="{DynamicResource Chip}" Padding="14,10" Margin="0,4,0,0">
              <TextBlock x:Name="homeEthics" TextWrapping="Wrap" FontSize="12.5" Foreground="{DynamicResource ChipText}"/>
            </Border>
          </StackPanel>
        </ScrollViewer>

        <!-- منصّات تعرض المدد -->
        <ScrollViewer x:Name="panBrowser" VerticalScrollBarVisibility="Auto" Visibility="Collapsed">
          <StackPanel Margin="26,22,26,22">
            <TextBlock x:Name="brH" Style="{StaticResource H1}"/>
            <TextBlock x:Name="brIntro" Style="{StaticResource Body}" Margin="0,0,0,16"/>
            <Border Style="{StaticResource Card}">
              <StackPanel>
                <TextBlock x:Name="brAT" Style="{StaticResource H2}"/>
                <TextBlock x:Name="brAD" Style="{StaticResource Body}"/>
                <StackPanel Orientation="Horizontal">
                  <Button x:Name="btnOpenExtFolder" Style="{StaticResource Primary}"/>
                  <Button x:Name="btnCopyExtUrl" Style="{StaticResource Ghost}"/>
                </StackPanel>
              </StackPanel>
            </Border>
            <Border Style="{StaticResource Card}">
              <StackPanel>
                <TextBlock x:Name="brBT" Style="{StaticResource H2}"/>
                <TextBlock x:Name="brBD" Style="{StaticResource Body}"/>
                <Button x:Name="btnCopyEngine" Style="{StaticResource Primary}"/>
              </StackPanel>
            </Border>
            <Border CornerRadius="10" Background="{DynamicResource Chip}" Padding="14,10">
              <TextBlock x:Name="brTip" TextWrapping="Wrap" FontSize="12.5" Foreground="{DynamicResource ChipText}"/>
            </Border>
          </StackPanel>
        </ScrollViewer>

        <!-- منصّات تُخفي المدد -->
        <Grid x:Name="panHidden" Visibility="Collapsed" Margin="26,22,26,22">
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <StackPanel Grid.Row="0">
            <TextBlock x:Name="hdH" Style="{StaticResource H1}"/>
            <TextBlock x:Name="hdIntro" Style="{StaticResource Body}" Margin="0,0,0,6"/>
            <TextBlock x:Name="hdPy" FontSize="12.5" Margin="0,2,0,10" TextWrapping="Wrap"/>
          </StackPanel>
          <TextBlock Grid.Row="1" x:Name="hdUrlLbl" Style="{StaticResource Body}" Margin="0,0,0,4"/>
          <Grid Grid.Row="2" Margin="0,0,0,12">
            <Grid.ColumnDefinitions>
              <ColumnDefinition Width="*"/>
              <ColumnDefinition Width="Auto"/>
              <ColumnDefinition Width="Auto"/>
            </Grid.ColumnDefinitions>
            <TextBox x:Name="txtUrl" Grid.Column="0" FontSize="13" Padding="8,7" VerticalContentAlignment="Center"
                     FlowDirection="LeftToRight" Background="{DynamicResource Surface}" Foreground="{DynamicResource Text}"
                     BorderBrush="{DynamicResource BtnBorder}"/>
            <Button x:Name="btnPaste" Grid.Column="1" Style="{StaticResource Ghost}" Margin="8,0,0,0" VerticalAlignment="Stretch"/>
            <Button x:Name="btnAnalyze" Grid.Column="2" Style="{StaticResource Primary}" Margin="8,0,0,0" VerticalAlignment="Stretch"/>
          </Grid>
          <Border Grid.Row="3" CornerRadius="10" Background="{DynamicResource LogBg}" Padding="2">
            <TextBox x:Name="txtLog" IsReadOnly="True" Background="Transparent" Foreground="{DynamicResource LogText}"
                     BorderThickness="0" FontFamily="Consolas" FontSize="12.5" FlowDirection="LeftToRight"
                     TextWrapping="NoWrap" VerticalScrollBarVisibility="Auto" HorizontalScrollBarVisibility="Auto"/>
          </Border>
          <StackPanel Grid.Row="4" Orientation="Horizontal">
            <Button x:Name="btnOpenRep2" Style="{StaticResource Ghost}"/>
            <TextBlock x:Name="hdNote" Style="{StaticResource Body}" FontSize="11.5" VerticalAlignment="Center" Margin="8,10,0,0"/>
          </StackPanel>
        </Grid>

        <!-- التقارير -->
        <Grid x:Name="panReports" Visibility="Collapsed" Margin="26,22,26,22">
          <Grid.RowDefinitions>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="Auto"/>
            <RowDefinition Height="*"/>
            <RowDefinition Height="Auto"/>
          </Grid.RowDefinitions>
          <TextBlock Grid.Row="0" x:Name="rpH" Style="{StaticResource H1}"/>
          <TextBlock Grid.Row="1" x:Name="rpIntro" Style="{StaticResource Body}" Margin="0,0,0,12"/>
          <Border Grid.Row="2" Style="{StaticResource Card}" Margin="0" Padding="6">
            <ListBox x:Name="lstReports" BorderThickness="0" Background="Transparent" Foreground="{DynamicResource Text}"
                     FontSize="13" DisplayMemberPath="Display"/>
          </Border>
          <StackPanel Grid.Row="3" Orientation="Horizontal">
            <Button x:Name="btnRefresh" Style="{StaticResource Ghost}"/>
            <Button x:Name="btnOpenReport" Style="{StaticResource Primary}"/>
            <Button x:Name="btnOpenRepFolder" Style="{StaticResource Ghost}"/>
          </StackPanel>
        </Grid>

        <!-- أدوات إضافية -->
        <ScrollViewer x:Name="panExtra" VerticalScrollBarVisibility="Auto" Visibility="Collapsed">
          <StackPanel Margin="26,22,26,22">
            <TextBlock x:Name="exH" Style="{StaticResource H1}"/>
            <Border Style="{StaticResource Card}">
              <StackPanel>
                <TextBlock x:Name="exClT" Style="{StaticResource H2}"/>
                <TextBlock x:Name="exClD" Style="{StaticResource Body}"/>
                <Button x:Name="btnLaunchClassic" Style="{StaticResource Primary}"/>
              </StackPanel>
            </Border>
            <Button x:Name="btnOpenProject" Style="{StaticResource Ghost}" Margin="0,0,0,18"/>
            <TextBlock x:Name="exFooter" FontSize="11.5" Foreground="{DynamicResource Muted}" TextWrapping="Wrap"/>
          </StackPanel>
        </ScrollViewer>
      </Grid>
    </Grid>

    <!-- شريط الحالة -->
    <Border Grid.Row="2" Background="{DynamicResource Bar}" BorderBrush="{DynamicResource Border}" BorderThickness="0,1,0,0" Padding="18,8">
      <TextBlock x:Name="lblStatus" FontSize="12.5" Foreground="{DynamicResource Sub}"/>
    </Border>
  </Grid>
</Window>
'@

# ------------------------------------------------------------------ إنشاء النافذة
$window = [System.Windows.Markup.XamlReader]::Parse($script:Xaml)

# جلب العناصر
$names = @('btnLang','btnTheme','lblTitle','lblSubtitle',
    'navHome','navBrowser','navHidden','navReports','navExtra',
    'panHome','panBrowser','panHidden','panReports','panExtra',
    'homeH','homeIntro','homeQ','card1T','card1D','btnGoBrowser','card2T','card2D','btnGoHidden','homeEthics',
    'brH','brIntro','brAT','brAD','btnOpenExtFolder','btnCopyExtUrl','brBT','brBD','btnCopyEngine','brTip',
    'hdH','hdIntro','hdPy','hdUrlLbl','txtUrl','btnPaste','btnAnalyze','txtLog','btnOpenRep2','hdNote',
    'rpH','rpIntro','lstReports','btnRefresh','btnOpenReport','btnOpenRepFolder',
    'exH','exClT','exClD','btnLaunchClassic','btnOpenProject','exFooter','lblStatus')
$c = @{}
foreach ($n in $names) { $c[$n] = $window.FindName($n) }

# ------------------------------------------------------------------ الدوال المساعدة
function Set-Status([string]$msg) { $c.lblStatus.Text = $msg }

function Apply-Theme {
    $t = $script:WTheme[$script:ThemeName]
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('<ResourceDictionary xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml">')
    foreach ($k in $t.Keys) { [void]$sb.Append(('<SolidColorBrush x:Key="{0}" Color="{1}"/>' -f $k, $t[$k])) }
    [void]$sb.Append('</ResourceDictionary>')
    $rd = [System.Windows.Markup.XamlReader]::Parse($sb.ToString())
    $window.Resources.MergedDictionaries.Clear()
    [void]$window.Resources.MergedDictionaries.Add($rd)
    if ($script:ThemeName -eq 'light') { $c.btnTheme.Content = [string][char]0xE708 } else { $c.btnTheme.Content = [string][char]0xE706 }
    try {
        $h = (New-Object System.Windows.Interop.WindowInteropHelper $window).Handle
        $dark = [int]([bool]($script:ThemeName -eq 'dark'))
        [void][Native.Dwm]::DwmSetWindowAttribute($h, 20, [ref]$dark, 4)
    } catch { }
    Save-Settings
}

$script:Panels = @{ home='panHome'; browser='panBrowser'; hidden='panHidden'; reports='panReports'; extra='panExtra' }
$script:NavBtns = @{ home='navHome'; browser='navBrowser'; hidden='navHidden'; reports='navReports'; extra='navExtra' }
function Show-Panel([string]$key) {
    foreach ($k in $script:Panels.Keys) {
        $c[$script:Panels[$k]].Visibility = if ($k -eq $key) { 'Visible' } else { 'Collapsed' }
        $nb = $c[$script:NavBtns[$k]]
        if ($k -eq $key) {
            $nb.SetResourceReference([System.Windows.Controls.Control]::BackgroundProperty, 'NavActive')
            $nb.SetResourceReference([System.Windows.Controls.Control]::ForegroundProperty, 'Text')
            $nb.FontWeight = 'SemiBold'
        } else {
            $nb.Background = [System.Windows.Media.Brushes]::Transparent
            $nb.SetResourceReference([System.Windows.Controls.Control]::ForegroundProperty, 'Sub')
            $nb.FontWeight = 'Normal'
        }
    }
    if ($key -eq 'reports') { Refresh-Reports }
}

function Apply-Language {
    $L = $script:Strings[$script:Lang]; $script:L = $L
    $window.FlowDirection = if ($script:Lang -eq 'ar') { 'RightToLeft' } else { 'LeftToRight' }
    $c.txtUrl.FlowDirection = 'LeftToRight'
    $c.txtLog.FlowDirection = 'LeftToRight'
    $window.Title       = $L.WinTitle
    $c.lblTitle.Text    = $L.Title
    $c.lblSubtitle.Text = $L.Subtitle
    $c.btnLang.Content  = $L.LangBtn
    $c.btnTheme.ToolTip = $L.ThemeTip
    $c.navHome.Content    = $L.NavHome
    $c.navBrowser.Content = $L.NavBrowser
    $c.navHidden.Content  = $L.NavHidden
    $c.navReports.Content = $L.NavReports
    $c.navExtra.Content   = $L.NavExtra
    $c.homeH.Text     = $L.HomeH;   $c.homeIntro.Text = $L.HomeIntro; $c.homeQ.Text = $L.HomeQ
    $c.card1T.Text    = $L.Card1T;  $c.card1D.Text = $L.Card1D; $c.btnGoBrowser.Content = $L.Card1Btn
    $c.card2T.Text    = $L.Card2T;  $c.card2D.Text = $L.Card2D; $c.btnGoHidden.Content = $L.Card2Btn
    $c.homeEthics.Text = $L.HomeEthics
    $c.brH.Text = $L.BrH; $c.brIntro.Text = $L.BrIntro
    $c.brAT.Text = $L.BrAT; $c.brAD.Text = $L.BrAD
    $c.btnOpenExtFolder.Content = $L.BrExtBtn; $c.btnCopyExtUrl.Content = $L.BrUrlBtn
    $c.brBT.Text = $L.BrBT; $c.brBD.Text = $L.BrBD; $c.btnCopyEngine.Content = $L.BrCopyBtn
    $c.brTip.Text = $L.BrTip
    $c.hdH.Text = $L.HdH; $c.hdIntro.Text = $L.HdIntro
    $c.hdUrlLbl.Text = $L.HdUrl; $c.btnPaste.Content = $L.HdPaste; $c.btnAnalyze.Content = $L.HdAnalyze
    $c.btnOpenRep2.Content = $L.HdOpenRep; $c.hdNote.Text = $L.HdNote
    $c.rpH.Text = $L.RpH; $c.rpIntro.Text = $L.RpIntro
    $c.btnRefresh.Content = $L.RpRefresh; $c.btnOpenReport.Content = $L.RpOpen; $c.btnOpenRepFolder.Content = $L.RpFolder
    $c.exH.Text = $L.ExH; $c.exClT.Text = $L.ExClT; $c.exClD.Text = $L.ExClD
    $c.btnLaunchClassic.Content = $L.ExClBtn; $c.btnOpenProject.Content = $L.ExProjBtn; $c.exFooter.Text = $L.ExFooter
    Update-PyStatus
    Set-Status $L.Ready
    Save-Settings
}

# --- كشف Python
function Resolve-Python {
    foreach ($n in 'python','py') {
        $cmd = Get-Command $n -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source) { return $cmd.Source }
    }
    return $null
}
$script:PyExe = Resolve-Python
function Update-PyStatus {
    if ($script:PyExe) {
        $c.hdPy.Text = ($script:L.PyOK -f (Split-Path $script:PyExe -Leaf))
        $c.hdPy.SetResourceReference([System.Windows.Controls.TextBlock]::ForegroundProperty, 'Ok')
        $c.btnAnalyze.IsEnabled = $true
    } else {
        $c.hdPy.Text = $script:L.PyNo
        $c.hdPy.SetResourceReference([System.Windows.Controls.TextBlock]::ForegroundProperty, 'Warn')
        $c.btnAnalyze.IsEnabled = $false
    }
}

# --- التقارير
function Refresh-Reports {
    $c.lstReports.Items.Clear()
    if (Test-Path $script:ReportsDir) {
        $files = Get-ChildItem $script:ReportsDir -File -ErrorAction SilentlyContinue |
                 Where-Object { $_.Extension -in '.html', '.csv' } |
                 Sort-Object LastWriteTime -Descending
        foreach ($f in $files) {
            $kb = [math]::Round($f.Length/1KB, 0)
            $disp = ('{0}    ·    {1}    ·    {2} KB' -f $f.Name, $f.LastWriteTime.ToString('yyyy-MM-dd HH:mm'), $kb)
            [void]$c.lstReports.Items.Add([pscustomobject]@{ Display = $disp; Path = $f.FullName })
        }
    }
    if ($c.lstReports.Items.Count -eq 0) {
        [void]$c.lstReports.Items.Add([pscustomobject]@{ Display = $script:L.RpEmpty; Path = $null })
    }
}
function Open-Path([string]$p) {
    if ($p -and (Test-Path $p)) { Start-Process -FilePath $p; Set-Status $script:L.Opened }
    else { Set-Status ($script:L.NoFile -f $p) }
}
function Open-Folder([string]$p) {
    if (Test-Path $p) { Start-Process explorer.exe $p; Set-Status $script:L.Opened }
    else { Set-Status ($script:L.NoFile -f $p) }
}

# --- تشغيل بايثون مع إخراج مباشر
$script:PyProc = $null; $script:PyQueue = $null; $script:PySrc = @(); $script:PyExitTicks = 0
$script:PyTimer = New-Object System.Windows.Threading.DispatcherTimer
$script:PyTimer.Interval = [TimeSpan]::FromMilliseconds(150)
$script:PyTimer.Add_Tick({
    if ($script:PyQueue) {
        while ($script:PyQueue.Count -gt 0) {
            $c.txtLog.AppendText([string]$script:PyQueue.Dequeue() + "`r`n")
        }
        $c.txtLog.ScrollToEnd()
    }
    if ($script:PyProc -and $script:PyProc.HasExited) {
        if ($script:PyQueue.Count -eq 0) {
            $script:PyExitTicks++
            if ($script:PyExitTicks -ge 3) { Finish-PythonAnalysis }
        }
    } else {
        $script:PyExitTicks = 0
    }
})
function Finish-PythonAnalysis {
    $script:PyTimer.Stop(); $script:PyExitTicks = 0
    foreach ($sid in $script:PySrc) { try { Unregister-Event -SourceIdentifier $sid -ErrorAction SilentlyContinue } catch { } }
    $script:PySrc = @()
    $code = -1; try { $code = $script:PyProc.ExitCode } catch { }
    try { $script:PyProc.Dispose() } catch { }
    $script:PyProc = $null
    $c.btnAnalyze.IsEnabled = ($null -ne $script:PyExe)
    if ($code -eq 0) { Set-Status $script:L.DoneOK } else { Set-Status ($script:L.DoneErr -f $code) }
    Refresh-Reports
}
function Start-PythonAnalysis {
    if (-not $script:PyExe) { Set-Status $script:L.NoPyRun; return }
    if ($script:PyProc) { return }
    $url = $c.txtUrl.Text.Trim()
    if ($url -notmatch '^https?://') { Set-Status $script:L.BadUrl; return }
    $c.txtLog.Clear(); $c.btnAnalyze.IsEnabled = $false; Set-Status $script:L.Running
    $script:PyQueue = [System.Collections.Queue]::Synchronized((New-Object System.Collections.Queue))
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $script:PyExe
    $psi.Arguments = ('"{0}" "{1}"' -f $script:PyScript, $url)
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.WorkingDirectory = $script:Root
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding  = [System.Text.Encoding]::UTF8
    try { $psi.EnvironmentVariables['PYTHONIOENCODING'] = 'utf-8' } catch { }
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    $script:PyProc = $proc
    $act = { if ($null -ne $EventArgs.Data) { $Event.MessageData.Enqueue($EventArgs.Data) } }
    $s1 = [guid]::NewGuid().ToString(); $s2 = [guid]::NewGuid().ToString()
    Register-ObjectEvent -InputObject $proc -EventName OutputDataReceived -Action $act -MessageData $script:PyQueue -SourceIdentifier $s1 | Out-Null
    Register-ObjectEvent -InputObject $proc -EventName ErrorDataReceived  -Action $act -MessageData $script:PyQueue -SourceIdentifier $s2 | Out-Null
    $script:PySrc = @($s1, $s2)
    try {
        [void]$proc.Start()
        $proc.BeginOutputReadLine(); $proc.BeginErrorReadLine()
        $script:PyExitTicks = 0
        $script:PyTimer.Start()
    } catch {
        Set-Status ("خطأ في التشغيل: " + $_.Exception.Message)
        Finish-PythonAnalysis
    }
}

# ------------------------------------------------------------------ الأحداث
$c.btnLang.Add_Click({ if ($script:Lang -eq 'ar') { $script:Lang = 'en' } else { $script:Lang = 'ar' }; Apply-Language })
$c.btnTheme.Add_Click({ if ($script:ThemeName -eq 'light') { $script:ThemeName = 'dark' } else { $script:ThemeName = 'light' }; Apply-Theme })

$c.navHome.Add_Click({ Show-Panel 'home' })
$c.navBrowser.Add_Click({ Show-Panel 'browser' })
$c.navHidden.Add_Click({ Show-Panel 'hidden' })
$c.navReports.Add_Click({ Show-Panel 'reports' })
$c.navExtra.Add_Click({ Show-Panel 'extra' })
$c.btnGoBrowser.Add_Click({ Show-Panel 'browser' })
$c.btnGoHidden.Add_Click({ Show-Panel 'hidden' })

$c.btnOpenExtFolder.Add_Click({ Open-Folder $script:ExtFolder })
$c.btnCopyExtUrl.Add_Click({ Set-Clipboard -Value 'chrome://extensions'; Set-Status $script:L.CopiedUrl })
$c.btnCopyEngine.Add_Click({
    if (Test-Path $script:Engine) {
        Set-Clipboard -Value (Get-Content -Raw -Encoding UTF8 $script:Engine)
        Set-Status $script:L.Copied
    } else { Set-Status ($script:L.NoFile -f $script:Engine) }
})

$c.btnPaste.Add_Click({ try { $c.txtUrl.Text = (Get-Clipboard -Raw).Trim() } catch { } })
$c.btnAnalyze.Add_Click({ Start-PythonAnalysis })
$c.txtUrl.Add_KeyDown({ param($s,$e) if ($e.Key -eq 'Return') { Start-PythonAnalysis } })
$c.btnOpenRep2.Add_Click({ Open-Folder $script:ReportsDir })

$c.btnRefresh.Add_Click({ Refresh-Reports })
$c.btnOpenReport.Add_Click({ $it = $c.lstReports.SelectedItem; if ($it -and $it.Path) { Open-Path $it.Path } })
$c.lstReports.Add_MouseDoubleClick({ $it = $c.lstReports.SelectedItem; if ($it -and $it.Path) { Open-Path $it.Path } })
$c.btnOpenRepFolder.Add_Click({ Open-Folder $script:ReportsDir })

$c.btnLaunchClassic.Add_Click({
    if (Test-Path $script:Classic) {
        Start-Process powershell.exe -ArgumentList '-STA','-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',$script:Classic
        Set-Status $script:L.Opened
    } else { Set-Status ($script:L.NoFile -f $script:Classic) }
})
$c.btnOpenProject.Add_Click({ Open-Folder $script:Root })

$window.Add_Closing({
    if ($script:PyProc -and -not $script:PyProc.HasExited) { try { $script:PyProc.Kill() } catch { } }
    foreach ($sid in $script:PySrc) { try { Unregister-Event -SourceIdentifier $sid -ErrorAction SilentlyContinue } catch { } }
})

# ------------------------------------------------------------------ التشغيل
Apply-Theme
Apply-Language
Show-Panel 'home'
$window.Add_ContentRendered({ Apply-Theme })   # يضمن تلوين شريط العنوان بعد توفّر المقبض
[void]$window.ShowDialog()
