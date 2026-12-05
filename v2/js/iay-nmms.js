/* "Today on NMMS" card of the public PBAY Muster Roll Summary (iay-report.html).
   Whole block, live from the public NMMS Daily Attendance report: Worker gramg-photo GET /reports/nmms?blk=WB-08-005 reads the
   portal itself when its last reading is older than 5 minutes and keeps it in Cloudflare D1 (no login: the figures are public).
   Left panel: block PD, GPs working, MRs, works, change since the day before, 8 days of bars.
   Right: one row per GP (works · MRs, share bar, %, PD); tap a GP → its works (work code, MR no, PD) and its own 8 days.
   Footer: updated time, Excel. Refresh = round button, top-right corner of the left tile. */
(function () {
  'use strict';
  var CFG = window.GRAMG_CONFIG || {};
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (t) { return String(t == null ? '' : t).replace(/[&<>"]/g, function (x) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[x]; }); };
  var nf = function (n) { return (Math.round((+n || 0) * 100) / 100).toLocaleString('en-IN'); };
  var letters = function (s) { return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var dlong = function (iso) { var d = new Date(iso + 'T00:00:00'); return isNaN(d) ? iso : WD[d.getDay()] + ' ' + d.getDate() + ' ' + MO[d.getMonth()]; };
  var dshort = function (iso) { var d = new Date(iso + 'T00:00:00'); return isNaN(d) ? iso : d.getDate() + ' ' + MO[d.getMonth()]; };
  var state = { data: null, lab: null, blk: '', gps: [], pick: '', open: {}, order: 'pd', busy: false };

  function istToday() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()); }
  function hhmm(t) { return new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }); }
  function short(code) { var p = String(code).split('/'); return p.length > 2 ? p.slice(1).join('/') : code; }

  // GP names of the report page (all GPs of the block) — a GP with no attendance is missing in NMMS, shown as 0
  function rowsWithZero(d) {
    var out = (d.rows || []).map(function (r) {
      var det = []; try { det = r[4] ? JSON.parse(r[4]) : []; } catch (e) {}
      return { name: r[0], works: +r[1] || 0, msrs: +r[2] || 0, pd: +r[3] || 0, detail: det };
    });
    var have = {}; out.forEach(function (r) { have[letters(r.name)] = 1; });
    // every GP of the block: the Pi's list, the GPs seen in the last days, and (PBA page) the page's own GP list
    var names = (d.gps || []).concat((d.days || []).map(function (x) { return x[1]; }), state.gps.map(function (g) { return g.gp_name; }));
    names.forEach(function (n) { var k = letters(n); if (k && !have[k]) { have[k] = 1; out.push({ name: String(n).toUpperCase(), works: 0, msrs: 0, pd: 0, detail: [], zero: true }); } });
    return out;
  }
  function byDay(d) {       // { day: { pd, gp: { NAME: pd } } }
    var o = {};
    (d.days || []).forEach(function (r) { var x = o[r[0]] || (o[r[0]] = { pd: 0, gp: {} }); x.pd += +r[2] || 0; x.gp[letters(r[1])] = +r[2] || 0; });
    return o;
  }
  function bars(list, cls) {          // list: [{day, v}] oldest → newest; last one = the shown day
    var max = Math.max.apply(null, list.map(function (x) { return x.v; }).concat([1]));
    return '<div class="' + cls + '">' + list.map(function (x, i) {
      return '<i class="' + (i === list.length - 1 ? 'on' : '') + '" style="height:' + Math.max(8, Math.round(x.v * 100 / max)) + '%" title="' + esc(dlong(x.day) + ': ' + nf(x.v) + ' PD') + '"></i>';
    }).join('') + '</div>';
  }
  function chg(now, before) {
    if (before == null) return '';
    var x = Math.round((now - before) * 100) / 100;
    return '<span class="nm-chg ' + (x > 0 ? 'up' : x < 0 ? 'down' : 'same') + '">' + (x > 0 ? '▲' : x < 0 ? '▼' : '=') + ' ' + nf(Math.abs(x)) + '</span>';
  }

  // After midnight (IST) the page shows TODAY with every GP at 0 until NMMS has attendance (Koushik 2026-12-05);
  // the last saved day stays in the 8-day bars and is the "vs" day.
  function toToday(j) {
    var t = istToday();
    if (!j || !j.day || j.day >= t) return j;
    var o = {}; for (var k in j) o[k] = j[k];
    o.shownDay = j.day; o.day = t; o.rows = [];
    return o;
  }
  // Non-PBA labour on muster rolls per GP (Daily Mandays All − IAY), read by the Worker at 5 AM and 10 AM (2026-12-05)
  function labMap() {
    var l = state.lab, o = null;
    if (l && l.rows && l.rows.length) { o = {}; l.rows.forEach(function (r) { o[letters(r[0])] = Math.max(0, (+r[1] || 0) - (+r[2] || 0)); }); }
    return o;
  }
  function attTxt(att, lab) { return nf(att) + ' / ' + nf(lab) + ' labour' + (lab ? ' (' + Math.round(att * 100 / lab) + '%)' : ''); }
  function model() {
    var d = state.data, rows = rowsWithZero(d), days = byDay(d), keys = Object.keys(days).sort().slice(-8);
    if (keys.indexOf(d.day) < 0) keys = keys.concat([d.day]).sort().slice(-8);
    var prev = keys.filter(function (k) { return k < d.day; }).pop();
    var tot = rows.reduce(function (t, r) { t.pd += r.pd; t.msrs += r.msrs; t.works += r.works; if (r.pd > 0) t.gps++; return t; }, { pd: 0, msrs: 0, works: 0, gps: 0 });
    return { d: d, rows: rows, days: days, keys: keys, prev: prev, tot: tot };
  }

  function render() {
    var box = $('nmBody'), d = state.data;
    if (!box) return;
    if (!d) { box.innerHTML = '<div class="muted" style="padding:12px">Loading…</div>'; return; }
    if (!d.day) { box.innerHTML = '<div class="muted" style="padding:12px">' + (d.error ? 'Could not read the NMMS report just now (' + esc(d.error) + '). It will try again in a few minutes.' : 'No attendance on the NMMS report yet.') + '</div>'; return; }
    var m = model(), tot = m.tot, days = m.days, prev = m.prev, isToday = d.day === istToday();
    if (d.shownDay) prev = null;
    var lm = labMap(), labTot = 0; if (lm) for (var lk in lm) labTot += lm[lk];            // all 0 before attendance: no red ▼ against yesterday
    var sorted = m.rows.slice().sort(state.order === 'name' ? function (a, b) { return a.name < b.name ? -1 : 1; } : function (a, b) { return b.pd - a.pd || (a.name < b.name ? -1 : 1); });
    var mine = state.pick ? letters(state.pick) : '', maxPd = Math.max.apply(null, m.rows.map(function (r) { return r.pd; }).concat([1]));

    var left =
      '<div class="nm-left"><i class="nm-shine"></i>' +
        '<button id="nmRef" class="nm-ref' + (state.busy ? ' spin' : '') + '" title="Refresh — read NMMS now" aria-label="Refresh">↻</button>' + '<div class="nm-tag"><span class="nm-pill">● NMMS</span> ' + esc(dlong(d.day).toUpperCase()) + '</div>' +
        '<div class="nm-blk">' + esc(d.block || 'Whole block') + '</div>' +
        '<div class="nm-big">' + nf(tot.pd) + (lm && labTot ? '<span class="nm-of">/' + nf(labTot) + '</span>' : '') + '<small>PD</small></div>' +
        (prev ? '<div class="nm-vs">' + chg(tot.pd, days[prev].pd) + ' vs ' + esc(dshort(prev)) + '</div>' : '') +
        '<div class="nm-st"><div><b>' + tot.gps + '</b><span>GPs working</span></div><div><b>' + nf(tot.msrs) + '</b><span>MRs</span></div><div><b>' + nf(tot.works) + '</b><span>works</span></div></div>' +
        (lm && labTot ? '<div class="nm-att"><div><em>' + Math.round(tot.pd * 100 / labTot) + '%</em> of labour on NMMS</div><div class="nm-attbar"><i style="width:' + Math.min(100, Math.round(tot.pd * 100 / labTot)) + '%"></i></div></div>' : '') +
        bars(m.keys.map(function (k) { return { day: k, v: k === d.day ? tot.pd : days[k].pd }; }), 'nm-bars') +
        '<div class="nm-bx"><span>' + esc(dshort(m.keys[0])) + '</span><span>' + esc(dlong(d.day)) + '</span></div>' +
        (d.shownDay ? '<div class="nm-note">No NMMS attendance yet today' + (d.at ? ' · checked ' + esc(hhmm(d.at)) : '') + '</div>' : '') +
        '<div class="nm-src">Gram Setu · from NMMS public report' + (d.at ? ' · ' + esc(hhmm(d.at)) : '') + '</div>' +
      '</div>';

    var list = sorted.map(function (r) {
      var k = letters(r.name), open = !!state.open[k], share = tot.pd ? Math.round(r.pd * 100 / tot.pd) : 0;
      var pv = prev ? (days[prev].gp[k] || 0) : null;
      var h = '<div class="nm-row' + (r.zero ? ' zero' : '') + (mine === k ? ' me' : '') + (open ? ' open' : '') + '" data-k="' + esc(k) + '">' +
        '<span class="nm-car">' + (open ? '⌄' : '›') + '</span>' +
        '<div class="nm-nm"><b>' + esc(r.name) + '</b><span>' + (r.zero ? 'no attendance' : nf(r.works) + ' works · ' + nf(r.msrs) + ' MRs') + '</span></div>' +
        // with labour numbers the bar and % = attendance of that GP's own labour (Koushik 2026-12-05); else share of the block
        (lm && lm[k] ? '<div class="nm-bar" title="' + esc(attTxt(r.pd, lm[k])) + '"><i style="width:' + Math.min(100, Math.round(r.pd * 100 / lm[k])) + '%"></i></div>' +
          '<div class="nm-pc">' + Math.round(r.pd * 100 / lm[k]) + '%</div>'
        : '<div class="nm-bar"><i style="width:' + Math.round(r.pd * 100 / maxPd) + '%"></i></div>' +
          '<div class="nm-pc">' + share + '%</div>') +
        '<div class="nm-pd"><b>' + nf(r.pd) + (lm && lm[k] != null ? '<small class="nm-of">/' + nf(lm[k]) + '</small>' : '') + '</b>' + (pv != null ? chg(r.pd, pv) : '') + '</div>' +
      '</div>';
      if (open) {
        var w = {};
        r.detail.forEach(function (x) { var o = w[x[0]] || (w[x[0]] = { code: x[0], mrs: [], pd: 0 }); o.mrs.push(x[1]); o.pd += +x[2] || 0; });
        var works = Object.keys(w).map(function (c) { return w[c]; }).sort(function (a, b) { return b.pd - a.pd; });
        h += '<div class="nm-det"><div class="nm-w">' + (works.length ? '<table class="nm-wt"><tr><th>Work code</th><th>Muster rolls</th><th>PD</th></tr>' + works.map(function (x) {
            return '<tr><td class="mono" title="' + esc(x.code) + '">' + esc(short(x.code)) + '</td><td class="mono">' + esc(x.mrs.join(', ')) + '</td><td><b>' + nf(x.pd) + '</b></td></tr>';
          }).join('') + '</table>' : '<div class="muted">' + (r.pd ? 'Work-wise list not read for this day.' : 'No attendance on NMMS ' + (isToday ? 'today' : 'this day') + '.') + '</div>') + '</div>' +
          '<div class="nm-g8">' + bars(m.keys.map(function (dd) { return { day: dd, v: dd === d.day ? r.pd : (days[dd].gp[k] || 0) }; }), 'nm-bars sm') + '<span class="muted">Last ' + m.keys.length + ' days</span></div></div>';
      }
      return h;
    }).join('');

    var right = '<div class="nm-right"><div class="nm-rh"><div><b>By GP</b> <span class="muted">· PD ' + esc(dlong(d.day)) + '</span></div>' +
      '<div class="nm-ord"><button data-nm-order="pd" class="' + (state.order === 'pd' ? 'on' : '') + '">PD</button><button data-nm-order="name" class="' + (state.order === 'name' ? 'on' : '') + '">A–Z</button></div></div>' +
      '<div class="nm-list">' + list + '</div></div>';

    var foot = '<div class="nm-foot"><div><span class="nm-dot ' + (d.at && Date.now() - new Date(d.at).getTime() < 2 * 3600000 ? 'ok' : 'old') + '">●</span> Updated <b>' + (d.at ? esc(hhmm(d.at)) : '—') + '</b> · ' + esc(dlong(d.at ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(d.at)) : d.day)) +
      ' · live from NMMS, read again every 5 minutes' + (d.error ? ' <span style="color:#b45309">· last reading failed, showing the saved one</span>' : '') +
      ' <span class="muted">· a GP with no attendance is not on the NMMS report, so it shows 0</span></div>' +
      '<div class="row"><button id="nmXlsx">⬇ Excel</button></div></div>';

    box.innerHTML = '<div class="nm-wrap">' + left + right + '</div>' + foot;
  }

  function excel() {
    if (!state.data || !state.data.day || !window.IaySummary) return;
    var m = model(), d = state.data;
    IaySummary.needXlsx().then(function () {
      var X = window.XLSX, aoa = [['Today on NMMS — ' + (d.block || d.blk) + ' — ' + dlong(d.day)], [], ['Gram Panchayat', 'Works', 'MRs', 'PD', 'Share %']];
      m.rows.slice().sort(function (a, b) { return b.pd - a.pd; }).forEach(function (r) { aoa.push([r.name, r.works, r.msrs, r.pd, m.tot.pd ? Math.round(r.pd * 1000 / m.tot.pd) / 10 : 0]); });
      aoa.push(['TOTAL', m.tot.works, m.tot.msrs, m.tot.pd, 100], [], ['Gram Panchayat', 'Work code', 'Muster roll', 'PD']);
      m.rows.forEach(function (r) { r.detail.forEach(function (x) { aoa.push([r.name, x[0], x[1], +x[2] || 0]); }); });
      aoa.push([], ['Source: NMMS Daily Attendance (public report), read ' + (d.at ? hhmm(d.at) : '') + ' · Gram Setu']);
      var ws = X.utils.aoa_to_sheet(aoa); ws['!cols'] = [{ wch: 22 }, { wch: 34 }, { wch: 12 }, { wch: 10 }, { wch: 9 }];
      var wb = X.utils.book_new(); X.utils.book_append_sheet(wb, ws, 'NMMS');
      X.writeFile(wb, 'NMMS_' + (d.blk || 'block') + '_' + d.day + '.xlsx');
    }).catch(function (e) { alert(e.message); });
  }

  // district / block names for the first live reading (the Worker matches by code first; names are only a fallback)
  var HINT = { 'WB-08-005': { dn: 'COOCH BEHAR', bn: 'DINHATA-I' } };
  function load(force) {
    if (!state.blk || !CFG.PHOTO_WORKER_URL) return Promise.resolve();
    state.busy = true; if (state.data) render();
    var hint = HINT[state.blk] || {};
    fetch(CFG.PHOTO_WORKER_URL.replace(/\/+$/, '') + '/reports/labour?blk=' + encodeURIComponent(state.blk))
      .then(function (r) { return r.ok ? r.json() : null; }).then(function (j) { if (j && j.rows) { state.lab = j; if (state.data) render(); } }).catch(function () {});
    return fetch(CFG.PHOTO_WORKER_URL.replace(/\/+$/, '') + '/reports/nmms?blk=' + encodeURIComponent(state.blk) + (force ? '&force=1' : '') +
      (hint.dn ? '&dn=' + encodeURIComponent(hint.dn) + '&bn=' + encodeURIComponent(hint.bn) : ''), { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)); })
      .then(function (j) { state.busy = false; state.data = toToday(j); $('nmCard').classList.remove('hidden'); render(); })
      .catch(function () { state.busy = false; $('nmCard').classList.remove('hidden'); if (state.data) render(); else $('nmBody').innerHTML = '<div class="muted" style="padding:12px">Could not load today\'s NMMS figures. It will try again at the next refresh.</div>'; });
  }

  document.addEventListener('click', function (e) {
    var t = e.target; if (!t.closest) return;
    var row = t.closest('.nm-row');
    if (row) { var k = row.getAttribute('data-k'); state.open[k] = !state.open[k]; render(); return; }
    var o = t.closest('[data-nm-order]');
    if (o) { state.order = o.getAttribute('data-nm-order'); render(); return; }
    if (t.closest('#nmXlsx')) { excel(); return; }
    if (t.closest('#nmRef')) load(true);
  });

  // own page (nmms.html?b=WB-08-005): start by itself and refresh every 5 minutes
  var own = document.body && document.body.getAttribute('data-nmms');
  if (own) {
    var b = (location.search.match(/[?&]b=(WB-\d{2}-\d{3})/i) || location.hash.match(/b=(WB-\d{2}-\d{3})/i) || [])[1] || own;
    state.blk = b.toUpperCase();
    try { var g = (location.search.match(/[?&]gp=([^&]+)/) || [])[1]; if (g) state.pick = decodeURIComponent(g.replace(/\+/g, ' ')); } catch (e) {}
    load();
    setInterval(function () { if (!document.hidden) load(); }, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden && state.data) load(); });
  }

  // called by iay-report.js after the GP list is loaded: gps = [{gp_name, jc_prefix}], pickName = picked GP's name ('' = all)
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
