/* =====================================================================
   Admin panel — "Quick links" page (2026-12-19, SQL v269).
   Bookmark cards for portal reports: one tap opens the saved address in a
   new tab. No live preview: each card shows an icon, the name, a short note
   and the site's address. Anyone in the Admin panel can add links:
     শুধু আমি (me) · এই GP-র সব Admin (gp) · সব GP-র সব Admin (all, Super Admin).
   ☆ pins a card to the Today page (kept in this browser only).
   Kept in its own file so admin.js stays as it is.
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('tab-qlinks') || !SB) return;

  var PIN_KEY = 'gramg2.qlPins';
  var ICONS = ['', '📊', '📋', '💰', '🏦', '👷', '🏠', '🗂️', '📄', '✅', '🔍', '📅', '⭐'];
  var COLORS = ['#1b4f9c', '#0f766e', '#b45309', '#7c3aed', '#be123c', '#15803d', '#0369a1', '#a16207', '#4338ca', '#c2410c'];
  var ql = { gp: null, rows: [], super: false, canGp: false, edit: null, icon: '' };

  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function loading(text) { var l = $('loading'); if (!l) return; $('loadingText').textContent = text || 'Loading...'; l.classList.toggle('show', !!text); }
  function status(msg, kind) { var s = $('status'); if (!s) return; s.textContent = msg || ''; s.className = 'status' + (msg ? ' show ' + (kind || 'info') : ''); }
  function missing(e) { return e && (e.status === 404 || /admin_quick_link/.test(e.message || '')); }
  function errText(e) {
    if (missing(e)) return 'Quick links-এর জন্য আগে Supabase-এ supabase/2026-12-19_quick_links_v269.sql চালাতে হবে।';
    var map = {
      NOT_AUTHORIZED: 'এটা করার অনুমতি আপনার নেই।', BAD_URL: 'Link-টা http:// বা https:// দিয়ে শুরু হতে হবে।',
      BAD_TITLE: 'নাম দিন (৮০ অক্ষরের মধ্যে)।', TOO_MANY: 'এখানে ২০০টার বেশি link রাখা যায় না। পুরোনো কিছু মুছে দিন।',
      NETWORK: 'Server-এর সঙ্গে যোগাযোগ হয়নি। Internet দেখে আবার চেষ্টা করুন।'
    };
    return map[e && e.code] || (e && e.message) || String(e);
  }
  function read(k) { try { return localStorage.getItem(k) || ''; } catch (_e) { return ''; } }
  function store(k, v) { try { localStorage.setItem(k, v); } catch (_e) { /* convenience only */ } }

  // only plain web addresses are opened (never javascript: or data:)
  function safeUrl(u) {
    u = String(u || '').trim();
    if (!/^https?:\/\/[^\s/]+/i.test(u)) return '';
    try { var x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch (_e) { return ''; }
  }
  function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_e) { return ''; } }
  function colorOf(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return COLORS[h % COLORS.length]; }
  function letters(t) {
    var w = String(t || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    if (!w.length) return '🔗';
    return (w.length > 1 ? Array.from(w[0])[0] + Array.from(w[1])[0] : Array.from(w[0]).slice(0, 2).join('')).toUpperCase();
  }
  var SCOPE_TAG = { me: 'শুধু আমি', gp: 'এই GP', all: 'সব GP' };

  /* ------------------------------ pins (this browser) ------------------------------ */
  function pins() { try { var a = JSON.parse(read(PIN_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (_e) { return []; } }
  function savePins(a) { store(PIN_KEY, JSON.stringify(a.slice(0, 12))); renderToday(); }
  function isPinned(id) { return pins().some(function (p) { return p.id === id; }); }
  function pinOf(r) { return { id: r.id, title: r.title, url: r.url, icon: r.icon || '', grp: r.grp }; }
  function togglePin(r) {
    var a = pins(), i = a.findIndex(function (p) { return p.id === r.id; });
    if (i >= 0) a.splice(i, 1); else a.push(pinOf(r));
    savePins(a); render();
  }
  // keep the Today copy in step with the server list (renamed / deleted links)
  function syncPins() {
    var byId = {}; ql.rows.forEach(function (r) { byId[r.id] = r; });
    var a = pins(), out = [];
    a.forEach(function (p) { if (byId[p.id]) out.push(pinOf(byId[p.id])); });
    if (JSON.stringify(out) !== JSON.stringify(a)) savePins(out);
  }
  function renderToday() {
    var box = $('tdQl'), list = $('tdQlPins'); if (!box || !list) return;
    var a = pins().slice(0, 6);
    box.classList.toggle('hidden', !a.length);
    list.innerHTML = '';
    a.forEach(function (p) {
      var u = safeUrl(p.url); if (!u) return;
      var x = el('a', null, 'ql-pin'); x.href = u; x.target = '_blank'; x.rel = 'noopener noreferrer'; x.title = p.title + ' · ' + host(u);
      x.appendChild(el('i', p.icon || '🔗')); x.appendChild(el('span', p.title));
      list.appendChild(x);
    });
  }
  if ($('tdQlAll')) $('tdQlAll').addEventListener('click', function () { var b = document.querySelector('.tab[data-tab="qlinks"]'); if (b) b.click(); });
  renderToday();

  /* ------------------------------ page ------------------------------ */
  function copyGps() {
    var src = $('phGp'), dst = $('qlGp'); if (!src || !dst) return;
    var keep = dst.value;
    dst.innerHTML = src.innerHTML; dst.disabled = src.disabled;
    dst.value = keep || src.value; if (!dst.value) dst.value = src.value;
  }
  function gp() { return Number($('qlGp').value) || null; }
  function gpName() { var o = $('qlGp').selectedOptions[0]; return o ? o.textContent.replace(/\s*\([^)]*\)\s*$/, '') : ''; }

  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var on = b.dataset.tab === 'qlinks';
      $('tab-qlinks').classList.toggle('hidden', !on);
      if (on) { copyGps(); load(); }
    });
  });
  $('qlGp').addEventListener('change', load);
  $('qlRefresh').addEventListener('click', load);
  $('qlSearch').addEventListener('input', render);
  $('qlAdd').addEventListener('click', function () { openForm(null); });

  function load() {
    var g = gp(); if (!g) return;
    ql.gp = g; loading('Loading links...');
    SB.rpc('admin_quick_links', { p_gp_id: g }).then(function (d) {
      loading(''); if (ql.gp !== g) return;
      $('qlSetup').textContent = '';
      d = d || {};
      ql.rows = (d.rows || []).filter(function (r) { return safeUrl(r.url); });
      ql.super = !!d.super; ql.canGp = !!d.can_gp;
      syncPins(); render();
    }, function (e) {
      loading(''); ql.rows = []; render();
      $('qlSetup').textContent = errText(e);
    });
  }

  function render() {
    var box = $('qlList'); box.innerHTML = '';
    var q = $('qlSearch').value.trim().toLowerCase();
    var rows = ql.rows.filter(function (r) {
      return !q || [r.title, r.note, r.grp, host(r.url)].join(' ').toLowerCase().indexOf(q) >= 0;
    });
    if (!rows.length) {
      var em = el('div', null, 'ql-empty');
      em.textContent = ql.rows.length ? 'এই খোঁজে কোনো link নেই।' : 'এখনও কোনো link নেই। "＋ Add link" দিয়ে portal report-এর link যোগ করুন।';
      box.appendChild(em); return;
    }
    var groups = [], byG = {};
    rows.forEach(function (r) { var g = r.grp || 'অন্যান্য'; if (!byG[g]) { byG[g] = []; groups.push(g); } byG[g].push(r); });
    groups.forEach(function (g) {
      var h = el('div', null, 'ql-grp'); h.appendChild(el('span', g)); h.appendChild(el('b', String(byG[g].length)));
      box.appendChild(h);
      var grid = el('div', null, 'ql-grid');
      byG[g].forEach(function (r) { grid.appendChild(card(r)); });
      box.appendChild(grid);
    });
  }

  function card(r) {
    var u = safeUrl(r.url), c = colorOf(r.grp || r.title);
    var a = el('a', null, 'ql-card'); a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer';
    a.title = r.title + '\n' + u;
    var prev = el('div', null, 'ql-prev'); prev.style.background = 'linear-gradient(135deg,' + c + ',' + c + 'cc)';
    prev.appendChild(el('div', r.icon || letters(r.title), 'ql-ico'));
    prev.appendChild(el('div', host(u), 'ql-host'));
    a.appendChild(prev);
    var body = el('div', null, 'ql-body');
    body.appendChild(el('div', r.title, 'ql-title'));
    if (r.note) body.appendChild(el('div', r.note, 'ql-note'));
    var foot = el('div', null, 'ql-foot');
    foot.appendChild(el('span', SCOPE_TAG[r.scope] || '', 'ql-tag'));
    foot.appendChild(el('span', 'খুলুন ↗', 'ql-open'));
    body.appendChild(foot);
    a.appendChild(body);

    var acts = el('div', null, 'ql-acts');
    var pin = el('button', isPinned(r.id) ? '★' : '☆'); pin.type = 'button';
    if (isPinned(r.id)) pin.className = 'on';
    pin.title = isPinned(r.id) ? 'Today পাতা থেকে সরান' : 'Today পাতায় রাখুন'; pin.setAttribute('aria-label', pin.title);
    pin.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); togglePin(r); });
    acts.appendChild(pin);
    if (r.can_edit) {
      var ed = el('button', '✎'); ed.type = 'button'; ed.title = 'Edit'; ed.setAttribute('aria-label', 'Edit ' + r.title);
      ed.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); openForm(r); });
      acts.appendChild(ed);
    }
    a.appendChild(acts);
    return a;
  }

  /* ------------------------------ add / edit form ------------------------------ */
  function drawIcons() {
    var box = $('qlIcons'); box.innerHTML = '';
    ICONS.forEach(function (ic) {
      var b = el('button', ic || 'Ab'); b.type = 'button'; b.title = ic ? ic : 'নামের অক্ষর';
      if (!ic) b.style.fontSize = '13px';
      if (ic === ql.icon) b.className = 'on';
      b.addEventListener('click', function () { ql.icon = ic; drawIcons(); });
      box.appendChild(b);
    });
  }
  function scopeVal() { var x = document.querySelector('input[name="qlScope"]:checked'); return x ? x.value : 'me'; }
  function setScope(v) { var x = document.querySelector('input[name="qlScope"][value="' + v + '"]'); if (x && !x.disabled) x.checked = true; }

  function openForm(r) {
    ql.edit = r;
    $('qlMTitle').textContent = r ? 'Link বদলান' : 'Add link';
    $('qlUrl').value = r ? r.url : ''; $('qlTitle').value = r ? r.title : '';
    $('qlNote').value = r ? (r.note || '') : ''; $('qlGrp').value = r ? (r.grp || '') : '';
    ql.icon = r ? (r.icon || '') : ''; drawIcons();
    var dl = $('qlGrpList'); dl.innerHTML = '';
    ql.rows.map(function (x) { return x.grp; }).filter(function (g, i, a) { return g && a.indexOf(g) === i; })
      .forEach(function (g) { var o = el('option'); o.value = g; dl.appendChild(o); });
    var gpIn = document.querySelector('input[name="qlScope"][value="gp"]'), allIn = document.querySelector('input[name="qlScope"][value="all"]');
    gpIn.disabled = !ql.canGp; $('qlScopeGp').classList.toggle('hidden', !ql.canGp);
    allIn.disabled = !ql.super; $('qlScopeAll').classList.toggle('hidden', !ql.super);
    $('qlScopeGpName').textContent = gpName() ? '(' + gpName() + ')' : '';
    setScope('me'); if (r) setScope(r.scope);
    $('qlMDel').classList.toggle('hidden', !r);
    $('qlErr').textContent = '';
    $('qlModal').classList.add('show'); document.body.style.overflow = 'hidden';
    setTimeout(function () { (r ? $('qlTitle') : $('qlUrl')).focus(); }, 30);
  }
  function closeForm() { $('qlModal').classList.remove('show'); document.body.style.overflow = ''; ql.edit = null; }
  $('qlMClose').addEventListener('click', closeForm);
  $('qlMNo').addEventListener('click', closeForm);
  $('qlModal').addEventListener('click', function (ev) { if (ev.target === $('qlModal')) closeForm(); });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && $('qlModal').classList.contains('show')) closeForm(); });

  // a pasted address with no name: suggest one from the page address
  $('qlUrl').addEventListener('change', function () {
    var u = $('qlUrl').value.trim();
    if (u && !/^https?:\/\//i.test(u) && /^[\w-]+(\.[\w-]+)+/.test(u)) { u = 'https://' + u; $('qlUrl').value = u; }
    if ($('qlTitle').value.trim() || !safeUrl(u)) return;
    try {
      var p = new URL(u).pathname.split('/').filter(Boolean).pop() || host(u);
      $('qlTitle').value = decodeURIComponent(p).replace(/\.aspx?$/i, '').replace(/[_-]+/g, ' ').slice(0, 80);
    } catch (_e) { /* leave empty */ }
  });

  $('qlMYes').addEventListener('click', function () {
    var u = safeUrl($('qlUrl').value), t = $('qlTitle').value.trim();
    if (!u) { $('qlErr').textContent = 'ঠিক link দিন, যেটা http:// বা https:// দিয়ে শুরু।'; $('qlUrl').focus(); return; }
    if (!t) { $('qlErr').textContent = 'Card-এর একটা নাম দিন।'; $('qlTitle').focus(); return; }
    var g = gp(); if (!g) return;
    var btn = $('qlMYes'); btn.disabled = true; $('qlErr').textContent = '';
    SB.rpc('admin_quick_link_save', {
      p_id: ql.edit ? ql.edit.id : null, p_gp_id: g, p_scope: scopeVal(), p_title: t, p_url: u,
      p_note: $('qlNote').value.trim() || null, p_grp: $('qlGrp').value.trim() || null, p_icon: ql.icon || null
    }).then(function () {
      btn.disabled = false; closeForm(); status('Link রাখা হয়েছে।', 'ok'); setTimeout(function () { status(''); }, 2500); load();
    }, function (e) { btn.disabled = false; $('qlErr').textContent = errText(e); });
  });

  $('qlMDel').addEventListener('click', function () {
    var r = ql.edit; if (!r) return;
    var who = r.scope === 'me' ? '' : (r.scope === 'gp' ? ' এই GP-র সব Admin-এর কাছ থেকেও মুছে যাবে।' : ' সব GP-র Admin-এর কাছ থেকেও মুছে যাবে।');
    if (!window.confirm('"' + r.title + '" link-টা মুছবেন?' + who)) return;
    var btn = $('qlMDel'); btn.disabled = true;
    SB.rpc('admin_quick_link_delete', { p_id: r.id }).then(function () {
      btn.disabled = false; closeForm();
      savePins(pins().filter(function (p) { return p.id !== r.id; }));
      load();
    }, function (e) { btn.disabled = false; $('qlErr').textContent = errText(e); });
  });
})();
