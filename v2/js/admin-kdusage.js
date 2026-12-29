/* =====================================================================
   Admin panel — "K-Desk usage" tab (SQL v263, Super Admin only).
   How many Demand / Allocation / MR / Wage List … entries each GP did through K-Desk.
   K-Desk 2.16.0+ sends per-day counts from every PC (kdesk_usage_push); this page reads
   admin_kdesk_usage(from, to). GP code "8-5-14" ↔ Gram Setu GP jc_prefix "WB-08-005-014".
   Kept in its own file so admin.js stays as it is.
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('tab-kdusage') || !SB) return;
  var XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
  // table columns: K-Desk run names (shared/kd-runlog.js) → column
  var COLS = [
    { k: 'dem', t: 'Demand', m: /^Work Demand$/ },
    { k: 'alc', t: 'Allocation', m: /^Work Allocation$/ },
    { k: 'sup', t: 'Sup. alloc', m: /^Supervisor Allocation$/ },
    { k: 'att', t: 'Attendance', m: /^Fill Attendance$/ },
    { k: 'pay', t: 'Payment only', m: /^Payment only$/ },
    { k: 'gwl', t: 'Gen. WL', m: /^Generate Wage List/ },
    { k: 'snd', t: 'Send pay', m: /^Send for Payment$/ },
    { k: 'npc', t: 'NPCI', m: /^NPCI/ },
    { k: 'oth', t: 'Other', m: /./ }
  ];
  var SKIP = /· Test$|^Other GP try$|^Locked 6 h$/;   // Send for Payment test runs (nothing sent); wrong-GP tries have their own box (SQL v264)
  var ku = { range: '7', from: null, to: null, data: null, gps: [], sel: null, me: null };

  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function loading(text) { $('loadingText').textContent = text || 'Loading...'; $('loading').classList.toggle('show', !!text); }
  function status(msg, kind) { var s = $('status'); s.textContent = msg || ''; s.className = 'status' + (msg ? ' show ' + (kind || 'info') : ''); if (msg) window.scrollTo({ top: 0, behavior: 'smooth' }); }
  function missing(e) { return e && (e.status === 404 || /admin_kdesk_usage/.test(e.message || '')); }
  function errText(e) {
    if (missing(e)) return 'Run supabase/2026-12-17_kdesk_usage_v263.sql in Supabase → SQL Editor first.';
    var map = { NOT_AUTHORIZED: 'Only the Super Admin can see K-Desk usage.', NETWORK: 'Could not reach the server. Check the internet connection.' };
    return map[e && e.code] || (e && e.message) || String(e);
  }
  function n(x) { return Number(x || 0).toLocaleString('en-IN'); }
  function iso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function norm(c) { var m = /(\d{1,2})-(\d{1,3})-(\d{1,3})\s*$/.exec(String(c || '')); return m ? +m[1] + '-' + (+m[2]) + '-' + (+m[3]) : ''; }
  function pad(g) { var a = String(g).split('-'); return a.length === 3 ? ('0' + a[0]).slice(-2) + '-' + ('00' + a[1]).slice(-3) + '-' + ('00' + a[2]).slice(-3) : g; }
  function col(f) { for (var i = 0; i < COLS.length; i++) if (COLS[i].m.test(f)) return COLS[i].k; return 'oth'; }
  function ago(s) {
    if (!s) return '—';
    var t = new Date(s), m = (Date.now() - t) / 60000;
    if (m < 60) return Math.max(1, Math.round(m)) + ' min ago';
    if (m < 24 * 60 && t.getDate() === new Date().getDate()) return 'Today ' + t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    var d = Math.floor((new Date(iso(new Date())) - new Date(iso(t))) / 864e5);
    return d <= 1 ? 'Yesterday' : d + ' days ago';
  }
  function range() {
    var t = new Date(), f = new Date(t);
    if (ku.range === 'today') return [iso(t), iso(t)];
    if (ku.range === '7') { f.setDate(t.getDate() - 6); return [iso(f), iso(t)]; }
    if (ku.range === 'month') return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(t)];
    if (ku.range === 'fy') return [iso(new Date(t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1, 3, 1)), iso(t)];
    return [ku.from || iso(t), ku.to || iso(t)];
  }
  function rangeLabel() { return { today: 'today', '7': '7 days', month: 'this month', fy: 'this FY' }[ku.range] || 'range'; }

  // only the Super Admin sees the tab (the database checks it again)
  function showTab(me) {
    ku.me = me; var sa = !!me && me.role === 'super_admin';
    $('kuTab').classList.toggle('hidden', !sa);
    if (sa && !ku.badgeAsked) {   // red count on the menu: tries on a GP outside the licence in the last 7 days
      ku.badgeAsked = true;
      var t = iso(new Date());
      SB.rpc('admin_kdesk_usage', { p_from: t, p_to: t }).then(function (d) { badge(d && d.tries7); }, function () {});
      access();
    }
  }
  function badge(n) { var b = $('kuBadge'); if (n !== undefined) ku.tries7 = Number(n) || 0; n = (ku.tries7 || 0) + (ku.waiting || 0); b.textContent = n ? String(n) : ''; b.classList.toggle('hidden', !n); }
  if (window.AdminMe) showTab(window.AdminMe);
  document.addEventListener('admin:me', function (e) { showTab(e.detail); });

  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var on = b.dataset.tab === 'kdusage';
      $('tab-kdusage').classList.toggle('hidden', !on);
      if (on) load();
    });
  });
  $('kuRange').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-r]'); if (!b) return;
    [].forEach.call($('kuRange').querySelectorAll('button[data-r]'), function (x) { x.classList.toggle('on', x === b); });
    ku.range = b.dataset.r;
    $('kuDates').classList.toggle('hidden', ku.range !== 'custom');
    if (ku.range === 'custom') { var r = range(); if (!$('kuFrom').value) $('kuFrom').value = r[0]; if (!$('kuTo').value) $('kuTo').value = r[1]; return; }
    load();
  });
  $('kuGo').addEventListener('click', function () { ku.from = $('kuFrom').value; ku.to = $('kuTo').value; load(); });
  $('kuRefresh').addEventListener('click', load);
  $('kuXlsx').addEventListener('click', excel);

  function load() {
    access();
    var r = range();
    loading('Loading K-Desk usage...');
    SB.rpc('admin_kdesk_usage', { p_from: r[0], p_to: r[1] }).then(function (d) {
      loading(''); $('kuSetup').textContent = '';
      ku.data = d || {}; badge(ku.data.tries7); build(); render(); tries();
    }, function (e) {
      loading(''); ku.data = null; ku.gps = []; render(); tries();
      if (missing(e)) { $('kuSetup').textContent = '⚠ ' + errText(e); return; }
      if (!e || !e.authLost) status(errText(e), 'err');
    });
  }

  // one entry per GP: Gram Setu GPs + any GP K-Desk was used in
  function build() {
    var d = ku.data, by = {}, gsBy = {};
    (d.gs || []).forEach(function (g) { var c = norm(g.jc); if (c) gsBy[c] = g; });
    function gp(c) {
      if (by[c]) return by[c];
      var nm = (d.names || {})[c], g = gsBy[c];
      by[c] = { code: c, name: g ? g.n : nm && nm.n ? nm.n : (c === '?' ? 'GP not known' : 'GP ' + pad(c)), inGs: !!g,
        c: {}, bad: {}, total: 0, days: {}, devs: [], pcs: {}, last: (d.last || {})[c] || null };
      return by[c];
    }
    Object.keys(gsBy).forEach(gp);
    (d.rows || []).forEach(function (r) {
      if (SKIP.test(r.f)) return;
      var g = gp(r.g), k = col(r.f);
      g.c[k] = (g.c[k] || 0) + (+r.o || 0); g.bad[k] = (g.bad[k] || 0) + (+r.b || 0); g.total += +r.o || 0;
    });
    (d.days || []).forEach(function (r) {
      if (SKIP.test(r.f)) return;
      var g = gp(r.g), k = col(r.f), x = g.days[r.d] || (g.days[r.d] = {});
      var grp = k === 'dem' ? 'dem' : k === 'alc' || k === 'sup' ? 'alc' : k === 'att' || k === 'pay' ? 'mr' : 'oth';
      x[grp] = (x[grp] || 0) + (+r.o || 0);
    });
    var devInfo = {}; (d.devices || []).forEach(function (v) { devInfo[v.id] = v; });
    if (d.bydev) {   // SQL v265: entries per GP split by PC / key
      (d.bydev || []).forEach(function (r) {
        if (SKIP.test(r.f)) return;
        var g = gp(r.g), x = g.pcs[r.dev];
        if (!x) { x = g.pcs[r.dev] = { id: r.dev, v: devInfo[r.dev] || { id: r.dev }, c: {}, total: 0, at: null }; g.devs.push(x.v); }
        var k = col(r.f), grp = k === 'dem' ? 'dem' : k === 'alc' || k === 'sup' ? 'alc' : k === 'att' || k === 'pay' ? 'mr' : 'oth';
        x.c[grp] = (x.c[grp] || 0) + (+r.o || 0); x.total += +r.o || 0; if (!x.at || r.at > x.at) x.at = r.at;
      });
    } else (d.devices || []).forEach(function (v) { (v.gps || []).forEach(function (c) { gp(c).devs.push(v); }); });
    ku.gps = Object.keys(by).map(function (c) { return by[c]; })
      .sort(function (a, b) { return b.total - a.total || (b.last ? 1 : 0) - (a.last ? 1 : 0) || a.name.localeCompare(b.name); });
  }

  function td(tr, text, cls) { var c = el('td', text, cls); tr.appendChild(c); return c; }
  function numCell(tr, v, bad) {
    var c = td(tr, n(v), v ? '' : 'z');
    if (bad) c.appendChild(el('span', n(bad) + ' not done', 'fail'));
  }
  function verOf(devs) { var v = devs.map(function (x) { return x.ver || ''; }).sort(function (a, b) { return b.localeCompare(a, undefined, { numeric: true }); }); return v[0] || ''; }
  function uniq(a) { return a.filter(function (x, i) { return x && a.indexOf(x) === i; }); }

  function render() {
    var head = $('kuHead'), body = $('kuBody'), stats = $('kuStats');
    head.innerHTML = ''; body.innerHTML = ''; stats.innerHTML = '';
    var hr = el('tr'); hr.appendChild(el('th', 'GP'));
    COLS.forEach(function (c) { hr.appendChild(el('th', c.t)); });
    ['Last used', 'PCs · version'].forEach(function (t) { hr.appendChild(el('th', t)); });
    head.appendChild(hr);
    if (!ku.data) { $('kuDetail').classList.add('hidden'); return; }

    var tot = {}, totBad = {}, using = 0, quiet = 0;
    ku.gps.forEach(function (g) {
      if (g.total) using++; else if (g.inGs) quiet++;
      COLS.forEach(function (c) { tot[c.k] = (tot[c.k] || 0) + (g.c[c.k] || 0); totBad[c.k] = (totBad[c.k] || 0) + (g.bad[c.k] || 0); });
    });
    var all = ku.gps.filter(function (g) { return g.total || g.inGs; }).length;
    [['GPs using K-Desk (' + rangeLabel() + ')', n(using) + ' of ' + n(all), quiet ? quiet + ' Gram Setu GP' + (quiet > 1 ? 's' : '') + ' with no K-Desk work' : 'Every GP used K-Desk', 'warn'],
     ['Demand entries', n(tot.dem), totBad.dem ? n(totBad.dem) + ' not done' : 'all done'],
     ['Allocation entries', n((tot.alc || 0) + (tot.sup || 0)), (totBad.alc || totBad.sup) ? n((totBad.alc || 0) + (totBad.sup || 0)) + ' not done' : 'all done'],
     ['MR Attendance + Payment', n((tot.att || 0) + (tot.pay || 0)), 'Wage lists made: ' + n(tot.gwl)]
    ].forEach(function (x) {
      var d = el('div', null, 'stat' + (x[3] ? ' ' + x[3] : '')); d.appendChild(el('div', x[1], 'n')); d.appendChild(el('div', x[0], 'l')); d.appendChild(el('div', x[2], 's')); stats.appendChild(d);
    });

    var rows = ku.gps.filter(function (g) { return g.total || g.inGs || g.last; });
    if (!rows.length) {
      var tr0 = el('tr'), c0 = el('td', 'No K-Desk usage yet. PCs start sending after they update to K-Desk 2.16.0 and finish a run.', 'muted');
      c0.colSpan = COLS.length + 3; c0.style.textAlign = 'left'; tr0.appendChild(c0); body.appendChild(tr0);
    }
    rows.forEach(function (g) {
      var tr = el('tr', null, 'gp' + (ku.sel === g.code ? ' sel' : ''));
      var gc = td(tr, null, 'gn'); gc.appendChild(el('b', g.name));
      var lic = uniq(g.devs.map(function (v) { return v.type ? (v.type === 'trial' ? 'Trial' : v.type) : ''; })).join(', ');
      gc.appendChild(el('small', (g.code === '?' ? 'runs from before K-Desk knew the GP' : 'WB-' + pad(g.code)) + (lic ? ' · ' + lic : '') + (g.inGs || g.code === '?' ? '' : ' · not in Gram Setu')));
      COLS.forEach(function (c) { numCell(tr, g.c[c.k], g.bad[c.k]); });
      var lu = td(tr, null); var fresh = g.last && Date.now() - new Date(g.last) < 3 * 864e5;
      lu.appendChild(el('span', null, 'ku-dot' + (fresh ? '' : ' off'))); lu.appendChild(document.createTextNode(ago(g.last)));
      td(tr, g.devs.length ? g.devs.length + ' · ' + verOf(g.devs) : '—');
      tr.addEventListener('click', function () { ku.sel = ku.sel === g.code ? null : g.code; render(); });
      body.appendChild(tr);
    });
    if (rows.length > 1) {
      var tt = el('tr', null, 'tot'); td(tt, 'Total (' + rangeLabel() + ')');
      COLS.forEach(function (c) { td(tt, n(tot[c.k])); }); td(tt, ''); td(tt, ''); body.appendChild(tt);
    }
    detail();
  }

  var GRP = [['dem', 'Demand', 'var(--gs-primary)'], ['alc', 'Allocation', '#7ea3d8'], ['mr', 'MR (Attendance + Payment)', 'var(--gs-accent)'], ['oth', 'Wage list / other', '#c3c8d6']];
  function detail() {
    var g = ku.gps.filter(function (x) { return x.code === ku.sel; })[0];
    $('kuDetail').classList.toggle('hidden', !g);
    if (!g) return;
    $('kuDayH').textContent = g.name + ' · day by day';
    $('kuPcH').textContent = g.name + ' · PCs';
    var r = range(), d0 = new Date(r[0]), d1 = new Date(r[1]), days = [], mx = 1;
    for (var d = new Date(d0); d <= d1 && days.length < 400; d.setDate(d.getDate() + 1)) days.push(iso(d));
    if (days.length > 62) days = days.filter(function (x) { return g.days[x]; });   // long range: only days with work
    days.forEach(function (x) { var v = g.days[x] || {}; mx = Math.max(mx, GRP.reduce(function (s, k) { return s + (v[k[0]] || 0); }, 0)); });
    var ch = $('kuChart'); ch.innerHTML = '';
    days.forEach(function (x) {
      var v = g.days[x] || {}, c = el('div', null, 'ku-col');
      var lab = el('span', new Date(x).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })); c.appendChild(lab);
      GRP.forEach(function (k) { var h = (v[k[0]] || 0) / mx * 130; if (h) { var i = el('i'); i.style.height = Math.max(2, h) + 'px'; i.style.background = k[2]; i.title = k[1] + ': ' + n(v[k[0]]); c.appendChild(i); } });
      c.title = x; ch.appendChild(c);
    });
    if (!days.length) ch.appendChild(el('div', 'No K-Desk work in this range.', 'muted'));
    var lg = $('kuLg'); lg.innerHTML = '';
    GRP.forEach(function (k) { var s = el('span'); var i = el('i'); i.style.background = k[2]; s.appendChild(i); s.appendChild(document.createTextNode(k[1])); lg.appendChild(s); });
    var pb = $('kuPcs'); pb.innerHTML = '';
    $('kuPcH').textContent = g.name + ' · entries by PC / key (' + rangeLabel() + ')';
    var pcs = Object.keys(g.pcs).map(function (k) { return g.pcs[k]; }).sort(function (a, b) { return b.total - a.total; });
    if (!pcs.length) pcs = g.devs.map(function (v) { return { id: v.id, v: v, c: {}, total: 0, at: null }; });
    if (!pcs.length) { var tr0 = el('tr'), c0 = el('td', 'No PC has sent data for this GP yet.', 'muted'); c0.colSpan = 9; tr0.appendChild(c0); pb.appendChild(tr0); }
    pcs.forEach(function (x) {
      var v = x.v || {}, tr = el('tr');
      td(tr, x.id);
      var lc = td(tr, null, 'gn'); lc.appendChild(el('b', v.name || (v.type === 'trial' ? 'Trial' : '—'))); lc.appendChild(el('small', v.type === 'trial' ? 'Trial' : v.type || ''));
      ['dem', 'alc', 'mr', 'oth'].forEach(function (k) { td(tr, n(x.c[k]), 'num' + (x.c[k] ? '' : ' z')); });
      var tc = td(tr, n(x.total), 'num'); tc.style.fontWeight = '700';
      td(tr, v.ver || '—'); td(tr, ago(x.at || v.seen));
      pb.appendChild(tr);
    });
  }

  // "Tried on other GP" (SQL v264): one row per PC × GP tried, newest first; Unlock while a 6-hour lock runs
  function tries() {
    var box = $('kuTries'), body = $('kuTriesBody'); body.innerHTML = '';
    var list = (ku.data && ku.data.tries) || [];
    box.classList.toggle('hidden', !list.length);
    if (!list.length) return;
    var nm = {}; ku.gps.forEach(function (g) { nm[g.code] = g.name; });
    var names = (ku.data && ku.data.names) || {}, by = {};
    list.forEach(function (t) {
      var k = t.dev + '|' + t.g, x = by[k] || (by[k] = { dev: t.dev, g: t.g, n: 0, locks: 0, lockAt: null, at: null, name: t.name, type: t.type, lgps: t.lgps, unlocked: t.unlocked });
      if (t.lock) { x.locks += +t.n || 0; if (!x.lockAt || t.at > x.lockAt) x.lockAt = t.at; } else x.n += +t.n || 0;
      if (!x.at || t.at > x.at) x.at = t.at;
    });
    Object.keys(by).map(function (k) { return by[k]; }).sort(function (a, b) { return a.at < b.at ? 1 : -1; }).forEach(function (x) {
      var tr = el('tr');
      td(tr, ago(x.at));
      var gn = nm[x.g] || (names[x.g] && names[x.g].n) || (x.g === '?' ? 'GP not known' : 'GP ' + pad(x.g));
      var c = td(tr, null, 'gn'); c.appendChild(el('b', gn)); c.appendChild(el('small', x.g === '?' ? '' : 'WB-' + pad(x.g)));
      td(tr, x.dev);
      // whose licence: the licensed GP(s) by name (Koushik: that is enough to know whose key it is)
      var lg = td(tr, null, 'gn'); lg.appendChild(el('b', licGps(x.lgps, nm, names) || 'GP not known'));
      lg.appendChild(el('small', (x.name ? x.name + ' · ' : '') + (x.type === 'trial' ? 'Trial' : x.type || '—')));
      td(tr, n(x.n));
      // locked now = a lock reported in the last 6 hours and no unlock after it
      var lockedNow = x.lockAt && Date.now() - new Date(x.lockAt) < 6 * 36e5 && !(x.unlocked && x.unlocked > x.lockAt);
      var st = td(tr, null);
      if (lockedNow) st.appendChild(el('span', 'Locked till ' + new Date(new Date(x.lockAt).getTime() + 6 * 36e5).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), 'ku-st lock'));
      else if (x.lockAt && x.unlocked && x.unlocked > x.lockAt) st.appendChild(el('span', 'Unlocked by you', 'ku-st ok'));
      else if (x.locks) st.appendChild(el('span', 'Was locked ' + x.locks + '×', 'ku-st warn'));
      else st.appendChild(el('span', 'Warned', 'ku-st warn'));
      var act = td(tr, null);
      if (lockedNow) {
        var b = el('button', 'Unlock', 'btn-primary btn-small');
        b.onclick = function () { unlock(x, gn); }; act.appendChild(b);
      }
      body.appendChild(tr);
    });
  }
  // PC approval (SQL v279). No function yet = the card stays hidden.
  function access() {
    SB.rpc('admin_kdesk_pcs').then(function (list) {
      list = list || [];
      ku.waiting = list.filter(function (p) { return p.status === 'pending' && p.kind === 'trial'; }).length; badge();
      var body = $('kuAccBody'); body.innerHTML = ''; $('kuAccess').classList.toggle('hidden', !list.length);
      list.forEach(function (p) {
        var tr = el('tr');
        td(tr, ago(p.last_seen));
        var c = td(tr, null, 'gn'); c.appendChild(el('b', p.gp_name || 'GP not known')); c.appendChild(el('small', p.gp_code || ''));
        td(tr, p.device_id);
        td(tr, p.kind === 'key' ? 'Key' : 'Trial');
        td(tr, p.version || '—');
        var live = p.status === 'approved' && new Date(p.until) > new Date();
        var st = td(tr, null);
        if (p.status === 'blocked') st.appendChild(el('span', 'Blocked', 'ku-st lock'));
        else if (p.kind === 'key') st.appendChild(el('span', 'Has key', 'ku-st ok'));
        else if (live) st.appendChild(el('span', 'Trial till ' + new Date(p.until).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }), 'ku-st ok'));
        else st.appendChild(el('span', p.status === 'approved' ? 'Trial ended' : 'Waiting', 'ku-st warn'));
        var act = td(tr, null);
        function btn(label, action, cls) { var b = el('button', label, cls + ' btn-small'); b.onclick = function () { setPc(p, action); }; act.appendChild(b); act.appendChild(document.createTextNode(' ')); }
        if (p.status === 'blocked') btn('Unblock', 'unblock', 'btn-light');
        else {
          if (p.kind === 'trial' && !live) btn(p.status === 'approved' ? 'Approve again' : 'Approve 3 days', 'approve', 'btn-primary');
          btn('Block', 'block', 'btn-light');
        }
        body.appendChild(tr);
      });
    }, function () { $('kuAccess').classList.add('hidden'); });
  }
  function setPc(p, action) {
    var who = (p.gp_name ? p.gp_name + ' · ' : '') + p.device_id;
    if (action === 'block' && !confirm('Block K-Desk on this PC?\n' + who)) return;
    loading('Saving...');
    SB.rpc('admin_kdesk_pc_set', { p_device: p.device_id, p_action: action }).then(function () {
      loading(''); status({ approve: 'Approved for 3 days: ', block: 'Blocked: ', unblock: 'Unblocked: ' }[action] + who, 'ok'); access();
    }, function (e) { loading(''); status(errText(e), 'err'); });
  }

  function licGps(lgps, nm, names) {
    return String(lgps || '').split(',').map(function (c) {
      var g = norm(c); if (!g) return '';
      return nm[g] || (names[g] && names[g].n) || 'WB-' + pad(g);
    }).filter(Boolean).join(', ');
  }
  function unlock(x, gn) {
    if (!confirm('Unlock K-Desk on PC ' + x.dev + ' now? It was locked for trying ' + gn + '. It opens the next time a portal page is loaded there.')) return;
    loading('Unlocking...');
    SB.rpc('admin_kdesk_unlock', { p_device: x.dev }).then(function () {
      loading(''); status('Unlocked. K-Desk on ' + x.dev + ' works again after the next portal page load.', 'ok'); load();
    }, function (e) { loading(''); status(missing(e) || /admin_kdesk_unlock/.test((e && e.message) || '') ? 'Run supabase/2026-12-17_kdesk_usage_tries_v264.sql in Supabase → SQL Editor first.' : errText(e), 'err'); });
  }

  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = XLSX_URL; s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('Could not load the Excel library. Check the internet.')); }; document.head.appendChild(s);
    });
  }
  function excel() {
    if (!ku.data) return;
    loading('Preparing Excel...');
    loadXlsx().then(function () {
      loading('');
      var r = range(), a = [['GP', 'GP code', 'In Gram Setu'].concat(COLS.map(function (c) { return c.t; }), COLS.map(function (c) { return c.t + ' not done'; }), ['Last used', 'PCs', 'Version'])];
      ku.gps.forEach(function (g) {
        a.push([g.name, g.code === '?' ? '?' : 'WB-' + pad(g.code), g.inGs ? 'Yes' : 'No'].concat(COLS.map(function (c) { return g.c[c.k] || 0; }), COLS.map(function (c) { return g.bad[c.k] || 0; }),
          [g.last ? new Date(g.last).toLocaleString('en-GB') : '', g.devs.length, verOf(g.devs)]));
      });
      var b = [['Date', 'GP', 'GP code', 'Tool', 'Entries OK', 'Runs']], nm = {};
      ku.gps.forEach(function (g) { nm[g.code] = g.name; });
      (ku.data.days || []).slice().sort(function (x, y) { return x.d < y.d ? -1 : x.d > y.d ? 1 : 0; }).forEach(function (x) {
        b.push([x.d, nm[x.g] || x.g, x.g === '?' ? '?' : 'WB-' + pad(x.g), x.f, +x.o || 0, +x.r || 0]);
      });
      var gp2 = [['GP', 'GP code', 'Device ID', 'Licence name', 'Licence', 'Demand', 'Allocation', 'MR (Att. + Pay)', 'Wage list / other', 'Total']];
      ku.gps.forEach(function (g) { Object.keys(g.pcs).forEach(function (k) { var x = g.pcs[k], v = x.v || {};
        gp2.push([g.name, g.code === '?' ? '?' : 'WB-' + pad(g.code), x.id, v.name || '', v.type || '', x.c.dem || 0, x.c.alc || 0, x.c.mr || 0, x.c.oth || 0, x.total]); }); });
      var c = [['Device ID', 'Licence name', 'Licence', 'Version', 'Last sent', 'GPs']];
      (ku.data.devices || []).forEach(function (v) { c.push([v.id, v.name || '', v.type || '', v.ver || '', v.seen ? new Date(v.seen).toLocaleString('en-GB') : '', (v.gps || []).map(function (x) { return nm[x] || x; }).join(', ')]); });
      var wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(a), 'By GP');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(b), 'By day');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(gp2), 'By GP and PC');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(c), 'PCs');
      XLSX.writeFile(wb, 'K-Desk-usage_' + r[0] + '_to_' + r[1] + '.xlsx');
    }, function (e) { loading(''); status(errText(e), 'err'); });
  }
})();
