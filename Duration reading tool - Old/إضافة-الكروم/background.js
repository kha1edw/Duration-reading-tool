// عند الضغط على أيقونة الإضافة: احقن المحرّك في الصفحة الحالية (عالَم الصفحة MAIN
// حتى يعمل fetch بجلسة المستخدم تماماً كما لو لُصق في الـConsole)، وشغّله تلقائياً.
chrome.action.onClicked.addListener(function (tab) {
  if (!tab || !tab.id) return;
  // (1) اضبط علم التشغيل التلقائي في سياق الصفحة
  chrome.scripting.executeScript(
    { target: { tabId: tab.id }, world: "MAIN", func: function () { window.__glpaeAuto = true; } },
    function () {
      // (2) احقن المحرّك — سيبدأ «قراءة هذه الصفحة» فوراً
      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, files: ["engine.js"], world: "MAIN" },
        function () {
          if (chrome.runtime.lastError) {
            console.warn("GLPAE:", chrome.runtime.lastError.message);
          }
        }
      );
    }
  );
});
