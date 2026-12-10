// Reports inside the Admin panel (2026-12-10, Koushik): the sidebar stays, report.html opens in a frame
// with the Admin's GP. Each sidebar entry (Overview, Payment tracking, …) is one page of report.html.
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  var sec = $('tab-report'), fr = $('repFrame');
  if (!sec || !fr) return;

  function gp() { var g = $('gGp'); return g ? g.value || '' : ''; }
  var loadedGp = null, page = 'home';
  function fit() {                                  // the frame fills the rest of the screen and scrolls inside
    if (sec.classList.contains('hidden')) return;
    var top = fr.getBoundingClientRect().top + (window.pageYOffset || 0);
    fr.style.height = Math.max(480, window.innerHeight - top - 8) + 'px';
  }
  function open(p) {
    page = p || page;
    var g = gp();
    if (fr.src && loadedGp === g) {                  // already open: switch page without reloading
      try { fr.contentWindow.postMessage({ type: 'GS_REP', gp: g, p: page }, location.origin); } catch (_e) { /* ignore */ }
    } else {
      loadedGp = g;
      fr.src = './report.html?embed=1&gp=' + encodeURIComponent(g) + '&p=' + encodeURIComponent(page);
    }
    setTimeout(fit, 0);
  }

  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var on = !!b.dataset.rp;
      sec.classList.toggle('hidden', !on);
      if (on) open(b.dataset.rp);
    });
  });
  var g = $('gGp');
  if (g) g.addEventListener('change', function () {
    if (sec.classList.contains('hidden') || !fr.src) return;
    loadedGp = g.value;
    try { fr.contentWindow.postMessage({ type: 'GS_REP', gp: g.value, p: page }, location.origin); } catch (_e) { /* ignore */ }
  });
  window.addEventListener('resize', fit);

  // a link inside the report opened another of its pages (e.g. Overview → Work Register): light that sidebar entry
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || e.source !== fr.contentWindow || !e.data || e.data.type !== 'GS_REP_PAGE') return;
    var b = document.querySelector('.tab[data-rp="' + e.data.p + '"]');
    page = e.data.p;
    if (b && !b.classList.contains('active')) b.click();
  });
})();
