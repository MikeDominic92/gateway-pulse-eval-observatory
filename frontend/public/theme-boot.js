// Dark-first theme boot (external file so CSP script-src 'self' holds without inline scripts).
(function () {
  var t = "dark";
  try {
    var q = new URLSearchParams(window.location.search).get("theme");
    if (q === "light" || q === "dark") t = q;
    else {
      var raw = window.localStorage.getItem("gatewaypulse:v1:state");
      var s = raw ? JSON.parse(raw) : null;
      if (s && s.v === 1 && (s.theme === "light" || s.theme === "dark")) t = s.theme;
    }
  } catch (e) {
    t = "dark";
  }
  document.documentElement.dataset.theme = t;
})();
