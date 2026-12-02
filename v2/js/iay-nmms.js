/* "Today on NMMS" card of the public PBAY Muster Roll Summary (iay-report.html).
   Whole block, from the public NMMS Daily Attendance report: the Pi reads it every hour and keeps it in Cloudflare D1
   (Worker gramg-photo GET /reports/nmms?blk=WB-08-005, no login: the figures are public on the portal).
   Block total PD, GPs working, muster rolls, works, change since the day before, 8 days of bars;
   one row per GP (PD + share); tap a GP → its works (work code, MR no, PD) and its own 8 days. */
(function () {
  'use strict';
  var CFG = window.GRAMG_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (x) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]; }); };
  var nf = function (n) { return (Math.round((+n || 0) * 100) / 100).toLocaleString('en-IN'); };
  var letters = function (s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  var dmy = function (iso) { var p = String(iso || '').split('-'); return p.length === 3 ? p[2] + '/' + p[1] : iso; };
  var state = { data: null, blk: '', gps: [], pick: '', open: {}, order: 'pd' };

  function istToday() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()); }
  function hhmm(iso) { return iso ? new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) : '—'; }

  // GP names of the report page (all GPs of the block) — a GP with no attendance is missing in NMMS, shown as 0
  function rowsWithZero(d) {
    var out = (d.rows || []).map(function (r) { return { name: r[0], works: +r[1] || 0, msrs: +r[2] || 0, pd: +r[3] || 0, detail: r[4] ? JSON.parse(r[4]) : [] }; });
    var have = {}; out.forEach(function (r) { have[letters(r.name)] = 1; });
    state.gps.forEach(function (g) { if (!have[letters(g.gp_name)]) out.push({ name: String(g.gp_name).toUpperCase(), works: 0, msrs: 0, pd: 0, detail: [], zero: true }); });
    return out;
  }
  function byDay(d) {       // { day: { total, gp: { NAME: pd } } } for the last 8 days
    var o = {};
    (d.days || []).forEach(function (r) { var x = o[r[0]] || (o[r[0]] = { pd: 0, msrs: 0, gp: {} }); x.pd += +r[2] || 0; x.msrs += +r[3] || 0; x.gp[letters(r[1])] = +r[2] || 0; });
    return o;
  }
  function bars(list, hi) {          // list: [{day, v}] oldest → newest
    var max = Math.max.apply(null, list.map(function (x) { return x.v; }).concat([1]));
    return '<div class="nm-bars">' + list.map(function (x, i) {
      var h = Math.max(2, Math.round(x.v * 44 / max));
      return '<div class="nm-bar' + (i === list.length - 1 && hi ? ' on' : '') + '" title="' + esc(dmy(x.day) + ': ' + nf(x.v) + ' PD') + '">' +
        '<i style="height:' + h + 'px"></i><span>' + esc(dmy(x.day).slice(0, 2)) + '</span></div>';
    }).join('') + '</div>';
  }
  function render() {
    var box = $('nmBody'), d = state.data;
    if (!box) return;
    if (!d) { box.innerHTML = '<div class="muted">Loading…</div>'; return; }
    if (!d.day) { box.innerHTML = '<div class="muted">No NMMS reading yet. The Pi reads the public NMMS report every hour (7 am – 8 pm).</div>'; return; }
    var rows = rowsWithZero(d), days = byDay(d), dayKeys = Object.keys(days).sort().slice(-8);
    var prevKey = dayKeys.filter(function (k) { return k < d.day; }).pop();
    var tot = rows.reduce(function (t, r) { t.pd += r.pd; t.msrs += r.msrs; t.works += r.works; if (r.pd > 0) t.gps++; return t; }, { pd: 0, msrs: 0, works: 0, gps: 0 });
    var isToday = d.day === istToday();
    var sorted = rows.slice().sort(state.order === 'name' ? function (a, b) { return a.name < b.name ? -1 : 1; } : function (a, b) { return b.pd - a.pd || (a.name < b.name ? -1 : 1); });
    var mine = state.pick ? letters(state.pick) : '';

    var dl = prevKey ? (function () { var x = Math.round((tot.pd - days[prevKey].pd) * 100) / 100; return '<span class="nm-dl ' + (x > 0 ? 'up' : x < 0 ? 'down' : 'same') + '">' + (x > 0 ? '▲ ' : x < 0 ? '▼ ' : '= ') + nf(Math.abs(x)) + ' vs ' + dmy(prevKey) + '</span>'; })() : '';
    var head =
      '<div class="nm-top">' +
        '<div class="nm-big"><b>' + nf(tot.pd) + '</b><span>Persondays ' + (isToday ? 'today' : 'on ' + dmy(d.day)) + '</span>' + dl + '</div>' +
        '<div class="nm-stats">' +
          '<div><b>' + tot.gps + '<small>/' + rows.length + '</small></b><span>GPs working</span></div>' +
          '<div><b>' + nf(tot.msrs) + '</b><span>Muster rolls</span></div>' +
          '<div><b>' + nf(tot.works) + '</b><span>Works</span></div>' +
        '</div>' +
        '<div class="nm-trend">' + bars(dayKeys.map(function (k) { return { day: k, v: k === d.day ? tot.pd : days[k].pd }; }), true) + '<span class="muted">Last ' + dayKeys.length + ' days (block PD)</span></div>' +
      '</div>';
    if (!isToday) head += '<div class="nm-note">Today\'s attendance is not on the NMMS report yet — showing ' + dmy(d.day) + '.</div>';

    var maxPd = Math.max.apply(null, rows.map(function (r) { return r.pd; }).concat([1]));
    var body = sorted.map(function (r) {
      var k = letters(r.name), open = !!state.open[k], share = tot.pd ? Math.round(r.pd * 1000 / tot.pd) / 10 : 0;
      var pv = prevKey && days[prevKey].gp[k] != null ? days[prevKey].gp[k] : (prevKey ? 0 : null);
      var tr = '<tr class="nm-gp' + (r.zero ? ' zero' : '') + (mine && mine === k ? ' me' : '') + (open ? ' open' : '') + '" data-k="' + esc(k) + '">' +
        '<td class="g">' + (r.detail.length || dayKeys.length > 1 ? '<span class="nm-car">' + (open ? '▾' : '▸') + '</span>' : '') + esc(r.name) + '</td>' +
        '<td><b>' + nf(r.pd) + '</b>' + (pv != null ? '<div class="nm-sm ' + (r.pd > pv ? 'up' : r.pd < pv ? 'down' : 'same') + '">' + (r.pd > pv ? '▲' : r.pd < pv ? '▼' : '=') + ' ' + nf(Math.abs(r.pd - pv)) + '</div>' : '') + '</td>' +
        '<td class="sh"><div class="nm-share"><i style="width:' + Math.round(r.pd * 100 / maxPd) + '%"></i></div><span>' + share + '%</span></td>' +
        '<td>' + nf(r.msrs) + '</td><td>' + nf(r.works) + '</td></tr>';
      if (open) {
        var w = {};
        r.detail.forEach(function (x) { var o = w[x[0]] || (w[x[0]] = { code: x[0], mrs: [], pd: 0 }); o.mrs.push(x[1]); o.pd += +x[2] || 0; });
        var works = Object.keys(w).map(function (c) { return w[c]; }).sort(function (a, b) { return b.pd - a.pd; });
        tr += '<tr class="nm-det"><td colspan="5"><div class="nm-detin">' +
          '<div class="nm-w">' + (works.length ? '<table class="nm-wt"><tr><th>Work code</th><th>Muster rolls</th><th>PD</th></tr>' + works.map(function (x) {
            return '<tr><td class="mono" title="' + esc(x.code) + '">' + esc(short(x.code)) + '</td><td class="mono">' + esc(x.mrs.join(', ')) + '</td><td><b>' + nf(x.pd) + '</b></td></tr>';
          }).join('') + '</table>' : '<div class="muted">' + (r.pd ? 'Work-wise list not read for this day.' : 'No attendance on NMMS ' + (isToday ? 'today' : 'this day') + '.') + '</div>') + '</div>' +
          '<div class="nm-g8">' + bars(dayKeys.map(function (dd) { return { day: dd, v: dd === d.day ? r.pd : (days[dd].gp[k] || 0) }; }), true) + '<span class="muted">' + esc(r.name) + ', last ' + dayKeys.length + ' days</span></div>' +
          '</div></td></tr>';
      }
      return tr;
    }).join('');
    var table = '<div class="table-wrap"><table class="nm-t"><tr><th class="l">Gram Panchayat</th><th>PD</th><th>Share</th><th>MRs</th><th>Works</th></tr>' + body +
      '<tr class="tot"><td class="g">TOTAL</td><td>' + nf(tot.pd) + '</td><td></td><td>' + nf(tot.msrs) + '</td><td>' + nf(tot.works) + '</td></tr></table></div>';
    box.innerHTML = head + table +
      '<div class="muted" style="margin-top:6px">Source: NMMS Daily Attendance (public report) · read ' + hhmm(d.at) + ' · the Pi reads it every hour, 7 am – 8 pm. A GP with no attendance is not on the report, so it shows 0. Tap a GP to see its works.</div>';
  }
  function short(code) { var p = String(code).split('/'); return p.length > 2 ? p.slice(1).join('/') : code; }

  function load() {
    if (!state.blk || !CFG.PHOTO_WORKER_URL) return Promise.resolve();
    return fetch(CFG.PHOTO_WORKER_URL.replace(/\/+$/, '') + '/reports/nmms?blk=' + encodeURIComponent(state.blk), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
      .then(function (j) { state.data = j; $('nmCard').classList.remove('hidden'); render(); })
      .catch(function () { if (!state.data) { $('nmCard').classList.remove('hidden'); $('nmBody').innerHTML = '<div class="muted">Could not load today\'s NMMS figures. It will try again at the next refresh.</div>'; } });
  }

  document.addEventListener('click', function (e) {
    var tr = e.target.closest && e.target.closest('tr.nm-gp');
    if (tr) { var k = tr.getAttribute('data-k'); state.open[k] = !state.open[k]; render(); return; }
    var o = e.target.closest && e.target.closest('[data-nm-order]');
    if (o) { state.order = o.getAttribute('data-nm-order'); [].forEach.call(document.querySelectorAll('[data-nm-order]'), function (b) { b.classList.toggle('on', b === o); }); render(); }
  });

  // called by iay-report.js after the GP list is loaded: gps = [{gp_name, jc_prefix}], pick = picked GP's name ('' = all)
  window.IayNmms = {
    set: function (gps, pickName) {
      state.gps = gps || []; state.pick = pickName || '';
      var p = (state.gps[0] && state.gps[0].jc_prefix) || '', blk = /^WB-\d{2}-\d{3}/.test(p) ? p.slice(0, 9) : '';
      if (blk && blk !== state.blk) { state.blk = blk; return load(); }
      render(); return Promise.resolve();
    },
    load: load
  };
})();
