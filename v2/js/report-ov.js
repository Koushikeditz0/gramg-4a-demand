// Report → Overview (2026-12-10, Koushik): numbers for the year, not today's to-do.
// Today = what to do now, MR · Wage · Payment = work lists, Report = FY money / mandays / GP comparison.
// Data: Work Register (R6.12 via Pi → R2), WL caste (report_caste), payment report (D1), eKYC from report_home.
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function n(x) { return Number(x || 0).toLocaleString('en-IN'); }
  function rs(x) { x = Number(x || 0); if (!x) return '₹0'; return x >= 1e7 ? '₹' + (x / 1e7).toFixed(2) + ' Cr' : x >= 1e5 ? '₹' + (x / 1e5).toFixed(2) + ' L' : '₹' + n(Math.round(x)); }
  function pct(a, b) { return b ? Math.round(a * 100 / b) : 0; }
  function objs(d) { var f = d.fields || []; return (d.rows || []).map(function (r) { var o = {}; f.forEach(function (k, i) { o[k] = r[i]; }); return o; }); }
  function pdate(s) {
    s = String(s || '').trim(); var m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
    m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
    return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
  }
  function fyStartYear() { var d = new Date(); return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; }
  var FY0 = new Date(fyStartYear(), 3, 1);
  var FY_LABEL = 'FY ' + fyStartYear() + '-' + String(fyStartYear() + 1).slice(2);
  function ago(ts) {
    if (!ts) return { t: 'no data yet', c: 'n' };
    var h = (Date.now() - new Date(ts).getTime()) / 36e5;
    var t = h < 1 ? Math.max(1, Math.round(h * 60)) + ' min ago' : h < 24 ? Math.round(h) + ' h ago' : Math.round(h / 24) + (Math.round(h / 24) === 1 ? ' day ago' : ' days ago');
    return { t: t, c: h <= 26 ? '' : h <= 24 * 7 ? 'w' : 'x' };
  }
  function fresh(ts, extra) { var a = ago(ts), s = el('small'); s.appendChild(el('span', null, 'dot' + (a.c ? ' ' + a.c : ''))); s.appendChild(document.createTextNode((extra ? extra + ' · ' : '') + a.t)); return s; }
  function head(box, title, ts, extra) { var h = el('h3', title); if (ts !== undefined) h.appendChild(fresh(ts, extra)); else if (extra) h.appendChild(el('small', extra)); box.appendChild(h); }

  var O = { reg: {}, caste: {}, pay: {}, C: null, seq: 0 };
  function cached(map, key, make) { if (!map[key]) map[key] = make().catch(function (e) { delete map[key]; return { err: (e && e.code) || 'ERR' }; }); return map[key]; }
  function getReg(pre) { return cached(O.reg, pre, function () { return SB.register(pre).then(function (d) { return { at: d.at, rows: objs(d) }; }); }); }
  function getCaste(gp) { return cached(O.caste, gp, function () { return SB.rpc('report_caste', { p_gp: gp }, { retry: true }); }); }
  function getPay(pre) { return cached(O.pay, pre, function () { return SB.payReport('mr', pre).then(function (d) { return { at: (d.at && d.at['mr:done'] && d.at['mr:done'].at) || null, rows: objs(d) }; }); }); }

  function isPba(code) { return /\/IAY\//i.test(code || ''); }
  function kindOk(code) { var k = O.C.kind; return k === 'all' || (k === 'pba') === isPba(code); }
  function isDone(s) { return /complet/i.test(s || ''); }
  function regSum(R) {
    var t = { paid: 0, booked: 0, md: 0, done: 0, cats: {}, ok: !!(R && R.rows && R.rows.length) };
    if (!t.ok) return t;
    R.rows.forEach(function (w) {
      if (!kindOk(w.code)) return;
      t.paid += w.paid_fy || 0; t.booked += w.booked_fy || 0; t.md += w.mandays_fy || 0;
      if (isDone(w.status)) { var d = pdate(w.done); if (d && d >= FY0) t.done++; }
      var c = w.cat || 'Other', x = t.cats[c] || (t.cats[c] = { paid: 0, booked: 0, over: 0 });
      x.paid += w.paid_fy || 0; x.booked += w.booked_fy || 0;
      if ((w.s_tot || 0) > 0 && Math.max(w.booked_all || 0, w.paid_all || 0) > w.s_tot + 1) x.over++;
    });
    return t;
  }
  function paySpeed(P) {
    var days = [];
    ((P && P.rows) || []).forEach(function (r) {
      if (r.kind !== 'done' || !kindOk(r.work_code)) return;
      var a = pdate(r.closure), b = pdate(r.sign2);
      if (!a || !b || b < FY0 || b < a) return;
      days.push(Math.round((b - a) / 864e5));
    });
    if (!days.length) return null;
    var sum = days.reduce(function (s, d) { return s + d; }, 0);
    return { n: days.length, avg: Math.round(sum / days.length), in15: pct(days.filter(function (d) { return d <= 15; }).length, days.length) };
  }
  function ekOf(list) {
    var e = { w: 0, r: 0, at: null };
    list.forEach(function (g) { var x = g.ekyc || {}; e.w += Number(x.workers || 0); e.r += Number(x.ready || 0); if (g.abps_at && (!e.at || g.abps_at > e.at)) e.at = g.abps_at; });
    return e;
  }

  // ---------------- draw ----------------
  function stat(label, value, sub, main) {
    var d = el('div', null, 'stat' + (main ? ' main' : '')); d.appendChild(el('span', label)); d.appendChild(el('b', value)); if (sub) d.appendChild(el('em', sub)); return d;
  }
  function drawStats(t, ek) {
    var s = $('ovStats'); s.innerHTML = '';
    s.appendChild(stat('Paid this FY', t.ok ? rs(t.paid) : '—', t.ok ? 'Booked ' + rs(t.booked) + ' this FY' : 'Work Register not ready', true));
    s.appendChild(stat('Mandays this FY', t.ok ? n(t.md) : '—', 'Work Register'));
    s.appendChild(stat('Works completed', t.ok ? n(t.done) : '—', 'Finished this FY'));
    s.appendChild(stat('Workers ready', ek.w ? pct(ek.r, ek.w) + '%' : '—', ek.w ? n(ek.r) + ' of ' + n(ek.w) + ' · eKYC + ABPS' : 'eKYC + ABPS'));
  }
  function drawMoney(t, at, single) {
    var b = $('ovMoney'); b.innerHTML = '';
    head(b, 'Where the money went', t.ok ? at : undefined, 'Work Register');
    if (!t.ok) { b.appendChild(el('div', 'Work Register data has not arrived yet. The Raspberry Pi sends it every night.', 'mut')); return; }
    var cats = Object.keys(t.cats).map(function (k) { var x = t.cats[k]; return { k: k, paid: x.paid, booked: Math.max(x.booked, x.paid), over: x.over }; })
      .filter(function (x) { return x.booked > 0; }).sort(function (a, c) { return c.booked - a.booked; });
    if (!cats.length) { b.appendChild(el('div', 'Nothing booked this FY yet.', 'mut')); return; }
    if (cats.length > 7) {
      var rest = cats.slice(6).reduce(function (o, x) { o.paid += x.paid; o.booked += x.booked; o.over += x.over; return o; }, { k: 'Other categories', paid: 0, booked: 0, over: 0, rest: true });
      cats = cats.slice(0, 6).concat([rest]);
    }
    var mx = cats[0].booked;
    cats.forEach(function (x) {
      var r = el('div'); r.className = 'cat' + (x.over ? ' over' : '') + (single && !x.rest ? ' click' : '');
      r.appendChild(el('span', x.k, 'cn'));
      var tr = el('div', null, 'tr'), i = el('i'), u = el('u');
      i.style.width = (x.booked * 100 / mx) + '%'; u.style.width = (x.paid * 100 / mx) + '%'; tr.appendChild(i); tr.appendChild(u); r.appendChild(tr);
      r.appendChild(el('span', rs(x.paid) + (x.over ? ' · ' + x.over + ' over' : ''), 'v'));
      r.title = 'Paid ' + rs(x.paid) + ' · Booked ' + rs(x.booked) + (x.over ? ' · ' + x.over + ' works spent more than sanction' : '');
      if (single && !x.rest) r.addEventListener('click', function () { O.C.openCat(x.k); });
      b.appendChild(r);
    });
    var k = el('div', null, 'k');
    k.innerHTML = '<span><i style="background:var(--gs-primary)"></i>Paid this FY</span><span><i style="background:var(--gs-primary);opacity:.4"></i>Booked, not paid</span>';
    if (single) k.appendChild(el('span', 'Tap a row for its works'));
    b.appendChild(k);
  }
  function drawCaste(d) {
    var b = $('ovCaste'); b.innerHTML = '';
    var ms = (d && d.months) || [];
    var fy = ms.reduce(function (m, x) { return x.fy && (!m || x.fy > m) ? x.fy : m; }, null);
    head(b, 'Wage list by caste', d && !d.err ? d.at || null : undefined, fy ? 'FY ' + fy : '');
    if (!fy) { b.appendChild(el('div', 'No data yet. It comes after ⚖ WL Caste is run in K-Desk.', 'mut')); return; }
    var t = { sc: 0, st: 0, gen: 0, unknown: 0, amount: 0 };
    ms.forEach(function (m) { if (m.fy === fy) Object.keys(t).forEach(function (k) { t[k] += Number(m[k] || 0); }); });
    var tot = t.amount || (t.sc + t.st + t.gen + t.unknown) || 1;
    var bar = el('div', null, 'cs');
    [['sc', 'var(--gs-primary)'], ['st', '#93b0d8'], ['gen', '#cbd5e1'], ['unknown', '#e8ebef']].forEach(function (p) { if (!t[p[0]]) return; var x = el('div'); x.style.width = (t[p[0]] * 100 / tot) + '%'; x.style.background = p[1]; bar.appendChild(x); });
    b.appendChild(bar);
    [['SC', t.sc, 'var(--gs-primary)'], ['ST', t.st, '#93b0d8'], ['Others', t.gen, '#cbd5e1']].concat(t.unknown ? [['Unknown', t.unknown, '#e8ebef']] : []).forEach(function (r) {
      var row = el('div', null, 'lrow'), l = el('span'), dot = el('i', null, 'dot'); dot.style.background = r[2];
      l.appendChild(dot); l.appendChild(document.createTextNode(r[0])); row.appendChild(l); row.appendChild(el('b', rs(r[1]))); b.appendChild(row);
    });
    var go = el('button', 'Month-wise →', 'lnk'); go.type = 'button'; go.addEventListener('click', function () { O.C.go('caste'); }); b.appendChild(go);
  }
  function drawPay(P) {
    var b = $('ovPay'); b.innerHTML = '';
    var sp = P && !P.err ? paySpeed(P) : null;
    head(b, 'Payment speed', P && !P.err ? P.at : undefined, P && P.err ? 'Payment data not linked' : '');
    if (!sp) { b.appendChild(el('div', P && P.err ? 'Payment reports are not switched on yet.' : 'No paid MRs this FY in the payment report yet.', 'mut')); return; }
    [['MR closed → FTO 2nd sign', sp.avg + ' days on average'], ['Paid within 15 days', sp.in15 + '%'], ['MRs counted (this FY)', n(sp.n)]].forEach(function (r) {
      var row = el('div', null, 'lrow'); row.appendChild(el('span', r[0])); row.appendChild(el('b', r[1])); b.appendChild(row);
    });
    var go = el('button', 'Payment tracking →', 'lnk'); go.type = 'button'; go.addEventListener('click', function () { O.C.go('pay'); }); b.appendChild(go);
  }
  function drawGps(rows) {
    var b = $('ovGps'); b.innerHTML = '';
    b.classList.toggle('hidden', rows.length < 2);
    if (rows.length < 2) return;
    head(b, 'All GPs, ' + FY_LABEL, undefined, 'Red = lowest in its column · tap a GP to open it');
    var cols = [['paid', 'Paid', rs], ['booked', 'Booked', rs], ['md', 'Mandays', n], ['done', 'Works done', n], ['ready', 'Ready', function (v) { return v == null ? '—' : v + '%'; }]];
    var low = {};
    cols.forEach(function (c) { var v = rows.filter(function (r) { return r.ok && r[c[0]] != null; }).map(function (r) { return r[c[0]]; }); low[c[0]] = v.length > 1 ? Math.min.apply(null, v) : null; });
    var t = el('table'), hr = el('tr'); hr.appendChild(el('th', 'GP')); cols.forEach(function (c) { hr.appendChild(el('th', c[1])); }); t.appendChild(hr);
    rows.forEach(function (r) {
      var tr = el('tr', null, 'click' + (r.cur ? ' cur' : '')); tr.appendChild(el('td', r.name));
      cols.forEach(function (c) {
        var v = r[c[0]], noReg = !r.ok && c[0] !== 'ready';
        tr.appendChild(el('td', noReg ? '—' : c[2](v), !noReg && low[c[0]] != null && v === low[c[0]] ? 'w' : noReg ? 'm' : ''));
      });
      tr.addEventListener('click', function () { O.C.pickGp(r.id); });
      t.appendChild(tr);
    });
    var w = el('div', null, 'tw'); w.appendChild(t); b.appendChild(w);
  }

  function show(C) {
    O.C = C; var my = ++O.seq;
    var gps = C.gps, single = !!C.gp;
    var list = single ? gps.filter(function (g) { return g.id === C.gp; }) : gps;
    $('ovSub').textContent = FY_LABEL + ' · numbers for the year' + (C.kind === 'pba' ? ' · PBA works only' : C.kind === 'other' ? ' · other works (no PBA)' : '');
    $('ovWhere').classList.toggle('hidden', !C.embed);
    var homeBy = {}; (C.home || []).forEach(function (h) { homeBy[h.id] = h; });
    var ek = ekOf(list.map(function (g) { return homeBy[g.id] || {}; }));
    drawStats({ ok: false }, ek);
    $('ovMoney').innerHTML = '<h3>Where the money went</h3><div class="mut">Loading…</div>';
    $('ovMoney').parentNode.classList.toggle('one', !single);
    $('ovPay').classList.add('hidden');   // 2026-12-26: Payment speed came from Muster Track, dropped
    ['ovCaste'].forEach(function (id) { $(id).classList.toggle('hidden', !single); $(id).innerHTML = '<div class="mut">Loading…</div>'; });

    Promise.all(list.map(function (g) { return g.jc_prefix ? getReg(g.jc_prefix) : Promise.resolve({ err: 'NO_PREFIX' }); })).then(function (regs) {
      if (my !== O.seq) return;
      var all = { ok: false, paid: 0, booked: 0, md: 0, done: 0, cats: {} }, at = null;
      regs.forEach(function (R) {
        var t = regSum(R); if (!t.ok) return;
        all.ok = true; all.paid += t.paid; all.booked += t.booked; all.md += t.md; all.done += t.done;
        Object.keys(t.cats).forEach(function (k) { var a = all.cats[k] || (all.cats[k] = { paid: 0, booked: 0, over: 0 }); a.paid += t.cats[k].paid; a.booked += t.cats[k].booked; a.over += t.cats[k].over; });
        if (R.at && (!at || R.at < at)) at = R.at;                 // oldest GP decides the dot
      });
      drawStats(all, ek); drawMoney(all, at, single);
    });
    if (single) {
      var g = list[0];
      getCaste(g.id).then(function (d) { if (my === O.seq) drawCaste(d); });
    }
    // GP comparison: every GP of this login (Work Register is small, one file per GP)
    if (gps.length > 1) {
      Promise.all(gps.map(function (x) { return x.jc_prefix ? getReg(x.jc_prefix) : Promise.resolve({ err: 'NO_PREFIX' }); })).then(function (regs) {
        if (my !== O.seq) return;
        drawGps(gps.map(function (x, i) {
          var t = regSum(regs[i]), e = ekOf([homeBy[x.id] || {}]);
          return { id: x.id, name: x.name, cur: x.id === C.gp, ok: t.ok, paid: t.paid, booked: t.booked, md: t.md, done: t.done, ready: e.w ? pct(e.r, e.w) : null };
        }));
      });
    } else drawGps([]);
  }

  function summaryText() {
    var C = O.C || {}, gps = C.gps || [], single = !!C.gp;
    var g = single ? gps.filter(function (x) { return x.id === C.gp; })[0] : null;
    var scope = g ? g.name : (gps.length > 1 ? 'All GPs (' + gps.length + ')' : 'Report');
    var lines = ['Gram Setu Report · ' + scope, FY_LABEL + (C.kind === 'pba' ? ' · PBA works only' : C.kind === 'other' ? ' · Other works' : '')];
    var cards = $('ovStats') ? $('ovStats').querySelectorAll('.stat') : [];
    [].forEach.call(cards, function (c) {
      var k = c.querySelector('span'), v = c.querySelector('b'), s = c.querySelector('em');
      if (k && v) lines.push('• ' + k.textContent + ': ' + v.textContent + (s && s.textContent ? ' (' + s.textContent + ')' : ''));
    });
    return lines.join('\n');
  }
  function copyText(txt, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, function () { fallbackCopy(txt, done); });
    } else fallbackCopy(txt, done);
  }
  function fallbackCopy(txt, done) {
    var ta = document.createElement('textarea');
    ta.value = txt; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (_e) { /* ignore */ }
    ta.remove(); done();
  }
  if ($('ovCopy')) $('ovCopy').addEventListener('click', function () {
    var b = $('ovCopy'), old = b.textContent;
    copyText(summaryText(), function () {
      b.textContent = 'Copied ✓';
      setTimeout(function () { b.textContent = old; }, 1600);
    });
  });
  if ($('ovPrint')) $('ovPrint').addEventListener('click', function () { window.print(); });

  window.ReportOv = { show: show };
})();
