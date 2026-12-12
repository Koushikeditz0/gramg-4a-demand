// IAY Tracker inside the Admin panel (2026-12-06): the sidebar stays, iay.html opens in a frame
// with the Admin's GP. iay.html hides its own header there and reports its height (no frame scroll).
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  var sec = $('tab-iaytrk'), fr = $('iaytrkFrame');
  if (!sec || !fr) return;

  function gp() { var g = $('gGp'), o = g && g.selectedOptions[0]; return o ? o.dataset.prefix || '' : ''; }
  var loadedGp = null, want = null;
  function open() {
    var p = want != null ? want : gp(); want = null;
    var simple = document.body.classList.contains('ui-simple');   // 2026-12-12: Simple mode (js/iay-simple.js)
    if (loadedGp === p + (simple ? '|s' : '') && fr.src) return;          // already open with this GP: keep its state
    loadedGp = p + (simple ? '|s' : '');
    fr.src = './iay.html?embed=1&gp=' + encodeURIComponent(p) + (simple ? '&simple=1' : '');   // gp= empty = whole Block
  }

  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var on = b.dataset.tab === 'iaytrk';
      sec.classList.toggle('hidden', !on);
      if (on) open();
    });
  });
  // the Admin's one GP picker changed while this page is open → reopen with that GP
  var g = $('gGp');
  if (g) g.addEventListener('change', function () { if (!sec.classList.contains('hidden')) open(); });

  // PBA works page: "IAY Tracker →" opens this page instead of leaving the Admin
  var link = $('idOpen');
  if (link) link.addEventListener('click', function (e) {
    var t = document.querySelector('.tab[data-tab="iaytrk"]'); if (!t) return;
    e.preventDefault();
    var s = $('idGp'); if (s && !s.disabled) want = s.value;          // same GP / Block as the PBA page
    t.click();
  });

  // PBA (IAY) page tabs: Tracker / Works & MB books
  document.querySelectorAll('.pbatabs button[data-go]').forEach(function (b) {
    b.addEventListener('click', function () { var t = document.querySelector('.tab[data-tab="' + b.dataset.go + '"]'); if (t) t.click(); });
  });

  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || e.source !== fr.contentWindow || !e.data || e.data.type !== 'GS_IAY_HEIGHT') return;
    var h = Number(e.data.h) || 0;
    if (h > 200) fr.style.height = h + 'px';
  });
})();
