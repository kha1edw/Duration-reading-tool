@echo off
chcp 65001 >nul
powershell -NoProfile -Command "Get-Content -Raw -Encoding UTF8 '%~dp0CourseExtractor.v3.js' | Set-Clipboard"
echo.
echo ✔ تم نسخ الأداة إلى الحافظة.
echo.
echo الخطوات التالية:
echo   1) افتح صفحة الكورس (أو لوحة التحكم) في Chrome وأنت مسجّل دخولك.
echo   2) اضغط F12  ثم افتح تبويب Console.
echo   3) إن ظهر تحذير عند اللصق: اكتب  allow pasting  ثم Enter (أول مرة فقط).
echo   4) الصق (Ctrl+V) ثم اضغط Enter.
echo   5) ستظهر لوحة زرقاء أعلى اليمين — اختر ما تريد.
echo.
pause
