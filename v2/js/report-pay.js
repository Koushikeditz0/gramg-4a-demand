// 💳 Payment tab of the Report page (2026-12-02).
// Data: Raspberry Pi reads the public MIS reports (Dynamic Muster Track, R8.1.1 FTO, R14.3 Delay)
// every 2 hours and keeps them in Cloudflare D1. Read here through the Worker (GramgSB.payReport).
// Nothing of this is in Supabase.
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function n(x) { return Number(x || 0).toLocaleString('en-IN'); }
  function rs(x) { x = Number(x || 0); if (!x) return '—'; return x >= 100000 ? '₹' + (x / 100000).toFixed(2) + ' L' : '₹' + n(Math.round(x)); }
  function dmy(d) { if (!d) return ''; var p = String(d).slice(0, 10).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d; }
  function when(ts) {
    if (!ts) return 'never';
    return new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }
  function objs(d) { var f = d.fields || []; return (d.rows || []).map(function (r) { var o = {}; f.forEach(function (k, i) { o[k] = r[i]; }); return o; }); }

  var STAGES = [['all', 'All pending'], ['fill', 'MR fill'], ['wl', 'Wage list'], ['sign1', '1st sign'], ['sign2', '2nd sign'], ['other', 'Other'], ['done', 'Paid (FTO signed)']];
  var LABEL = { fill: 'MR fill pending', wl: 'WL pending', sign1: '1st sign pending', sign2: '2nd sign pending', other: 'Pending', done: 'FTO signed' };
  var T = { tab: 'mr', stage: 'all', q: '', limit: 300, gp: null, ctx: null, mr: null, fto: null, blk: null, ftox: null, wq: '', wlimit: 300 };

  var ERR = { NO_D1: 'Payment data is not switched on yet (Cloudflare D1 not linked to the Worker).', NO_WORKER: 'Worker address is missing in config.js.',
    NOT_AUTHORIZED: 'You are not allowed to see this GP.', NETWORK: 'Check your internet connection and try again.' };
  function fail(e) { if (e && e.authLost) return; T.ctx.loading(''); T.ctx.status(ERR[e && e.code] || T.ctx.errText(e)); }

  function show(ctx) {
    T.ctx = ctx;
    if (!ctx.gp) { ctx.status('First pick a GP from the list above.'); return; }
    if (T.gp !== ctx.gp) { T.gp = ctx.gp; T.mr = T.fto = T.blk = T.ftox = null; T.wq = ''; T.wlimit = 300; T.stage = 'all'; T.q = ''; T.limit = 300; }
    renderTabs(); load();
  }
  function renderTabs() {
    var box = $('payTab'); box.innerHTML = '';
    [['mr', '📋 MR → payment'], ['fto', '🏦 FTO'], ['blk', '🗺 Block']].forEach(function (x) {
      var b = el('button', x[1]); b.type = 'button'; if (T.tab === x[0]) b.className = 'on';
      b.addEventListener('click', function () { T.tab = x[0]; T.limit = 300; renderTabs(); load(); });
      box.appendChild(b);
    });
  }
  function load() {
    var key = T.tab, pre = T.ctx.prefix;
    if (!pre) { T.ctx.status('This GP\'s Job Card prefix is not known.'); return; }
    if (T[key]) { draw(); return; }
    T.ctx.loading('Loading payment data...');
    var p = SB.payReport(key === 'blk' ? 'block' : key, pre);
    // FTO tab also reads "waiting for sign" + worker-wise payment (only for GPs the Pi reads them for; empty otherwise)
    if (key === 'fto') p = Promise.all([p, SB.payReport('ftox', pre).catch(function () { return null; })]).then(function (a) { T.ftox = a[1]; return a[0]; });
    p.then(function (d) { T[key] = d; T.ctx.loading(''); draw(); }, fail);
  }
  function draw() {
    var body = $('payBody'); body.innerHTML = '';
    if (T.tab === 'mr') drawMr(body); else if (T.tab === 'fto') drawFto(body); else drawBlk(body);
  }

  // ---------------- MR → payment (Dynamic Muster Track) ----------------
  function drawMr(body) {
    var d = T.mr, rows = objs(d), at = d.at || {};
    $('payAt').textContent = 'Pending: ' + when(at['mr:pending'] && at['mr:pending'].at) + ' · Paid: ' + when(at['mr:done'] && at['mr:done'].at);
    if (!rows.length) { body.appendChild(el('div', 'No data yet. The Raspberry Pi sends it every 2 hours (09:00–21:00) and paid MRs once a night.', 'mut')); return; }
    var cnt = { all: 0 };
    rows.forEach(function (r) { var s = r.kind === 'done' ? 'done' : r.stage || 'other'; r._s = s; cnt[s] = (cnt[s] || 0) + 1; if (s !== 'done') cnt.all++; });
    var seg = el('div', null, 'seg');
    STAGES.forEach(function (s) {
      if (s[0] !== 'all' && !cnt[s[0]]) return;
      var b = el('button', s[1]); b.type = 'button'; b.appendChild(el('b', n(cnt[s[0]] || 0)));
      if (T.stage === s[0]) b.className = 'on';
      b.addEventListener('click', function () { T.stage = s[0]; T.limit = 300; draw(); });
      seg.appendChild(b);
    });
    body.appendChild(seg);
    var tools = el('div', null, 'tools'), q = el('input'); q.type = 'search'; q.placeholder = 'Search MR no, work code, WL, FTO or staff'; q.value = T.q;
    var cb = el('button', '⭳ Excel (CSV)', 'btn sm'); cb.type = 'button';
    tools.appendChild(q); tools.appendChild(cb); body.appendChild(tools);
    var list = el('div'); body.appendChild(list);
    function pick() {
      var qq = T.q.toLowerCase();
      return rows.filter(function (r) {
        if (T.stage === 'all' ? r._s === 'done' : r._s !== T.stage) return false;
        return !qq || [r.mr_no, r.work_code, r.wl_no, r.fto_no, r.staff].join(' ').toLowerCase().indexOf(qq) >= 0;
      }).sort(function (a, b) { return (b.stage_days || 0) - (a.stage_days || 0) || String(a.closure).localeCompare(String(b.closure)); });
    }
    function paint() {
      var sel = pick(); list.innerHTML = '';
      var tw = el('div', null, 'tw'), t = el('table', null, 'ltab'), hr = el('tr');
      ['MR', 'Work code', 'Closed', 'Stage', 'Days', 'WL no', 'FTO no', '1st sign', '2nd sign', 'Staff'].forEach(function (h) { hr.appendChild(el('th', h)); });
      t.appendChild(hr);
      sel.slice(0, T.limit).forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('td', r.mr_no + (r.rec ? ' · ' + r.rec : '')));
        tr.appendChild(el('td', r.work_code, 'mono'));
        tr.appendChild(el('td', dmy(r.closure)));
        var st = el('td'); st.appendChild(el('span', LABEL[r._s] || r._s, 'tag' + (r._s === 'done' ? ' done' : (r.stage_days || 0) > 15 ? ' over' : ''))); tr.appendChild(st);
        tr.appendChild(el('td', r.stage_days == null ? '' : String(r.stage_days), (r.stage_days || 0) > 15 ? 'bad' : ''));
        tr.appendChild(el('td', r.wl_no || '', 'mono'));
        tr.appendChild(el('td', r.fto_no || '', 'mono'));
        tr.appendChild(el('td', dmy(r.sign1)));
        tr.appendChild(el('td', dmy(r.sign2)));
        tr.appendChild(el('td', r.staff || '', 'nm'));
        t.appendChild(tr);
      });
      tw.appendChild(t); list.appendChild(tw);
      list.appendChild(el('div', n(Math.min(sel.length, T.limit)) + ' of ' + n(sel.length) + ' rows. Days = how long this step has been waiting (portal).', 'mut'));
      if (sel.length > T.limit) { var m = el('button', 'Show more', 'btn sm more'); m.type = 'button'; m.addEventListener('click', function () { T.limit += 500; paint(); }); list.appendChild(m); }
    }
    q.addEventListener('input', function () { T.q = q.value.trim(); T.limit = 300; paint(); });
    cb.addEventListener('click', function () {
      T.ctx.csv('MR_payment_' + T.ctx.name + '_' + T.stage, ['MR No', 'Record', 'Work Code', 'Closure', 'Stage', 'Days waiting', 'WL Date', 'WL No', 'FTO No', 'FTO Date', '1st sign', '2nd sign', 'Staff'],
        pick().map(function (r) { return [r.mr_no, r.rec, r.work_code, dmy(r.closure), LABEL[r._s] || r._s, r.stage_days, dmy(r.wl_date), r.wl_no, r.fto_no, dmy(r.fto_date), dmy(r.sign1), dmy(r.sign2), r.staff]; }));
    });
    paint();
  }

  // ---------------- FTO sent to bank ----------------
  function drawFto(body) {
    var d = T.fto, rows = objs(d), at = d.at || {};
    $('payAt').textContent = 'Updated ' + when(at['fto:sent'] && at['fto:sent'].at);
    drawFtox(body);
    if (!rows.length) { body.appendChild(el('div', 'No FTO data yet for this GP.', 'mut')); return; }
    body.appendChild(el('div', '🏦 FTOs sent to bank', 'sec'));
    rows.sort(function (a, b) { return String(b.fto_date).localeCompare(String(a.fto_date)) || String(b.k).localeCompare(String(a.k)); });
    var t = { fto: rows.length, txn: 0, amt: 0, ok: 0, rej: 0, amtRej: 0, inv: 0 };
    rows.forEach(function (r) { t.txn += +r.txn || 0; t.amt += +r.amt || 0; t.ok += +r.txn_ok || 0; t.rej += +r.txn_rej || 0; t.amtRej += +r.amt_rej || 0; t.inv += +r.invalid || 0; });
    var g = el('div', null, 'money');
    [['FTOs', n(t.fto)], ['Transactions', n(t.txn)], ['Amount', rs(t.amt)], ['Processed by bank', n(t.ok)], ['Rejected', n(t.rej) + (t.amtRej ? ' · ' + rs(t.amtRej) : '')]].forEach(function (x) {
      var c = el('div'); c.appendChild(el('b', x[1])); c.appendChild(document.createTextNode(x[0])); g.appendChild(c);
    });
    body.appendChild(g);
    if (t.inv) body.appendChild(el('div', '⚠ Invalid account: ' + n(t.inv) + ' transaction(s)', 'bad'));
    var tw = el('div', null, 'tw'), tb = el('table', null, 'ltab'), hr = el('tr');
    ['Date', 'FTO no', 'Txn', 'Amount', 'Processed', 'Rejected', 'Invalid A/c', 'Head'].forEach(function (h) { hr.appendChild(el('th', h)); });
    tb.appendChild(hr);
    rows.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(el('td', dmy(r.fto_date)));
      tr.appendChild(el('td', r.k, 'mono'));
      tr.appendChild(el('td', n(r.txn)));
      tr.appendChild(el('td', rs(r.amt)));
      tr.appendChild(el('td', n(r.txn_ok), r.txn_ok ? 'ok' : ''));
      tr.appendChild(el('td', r.txn_rej ? n(r.txn_rej) + ' · ' + rs(r.amt_rej) : '0', r.txn_rej ? 'bad' : ''));
      tr.appendChild(el('td', n(r.invalid), r.invalid ? 'bad' : ''));
      tr.appendChild(el('td', r.head || '', 'mono'));
      tb.appendChild(tr);
    });
    tw.appendChild(tb); body.appendChild(tw);
    var cb = el('button', '⭳ Excel (CSV)', 'btn sm more'); cb.type = 'button';
    cb.addEventListener('click', function () {
      T.ctx.csv('FTO_' + T.ctx.name, ['FTO Date', 'FTO No', 'Head', 'Transactions', 'Amount', 'Txn processed', 'Amount processed', 'Txn rejected', 'Amount rejected', 'Total processed', 'Invalid A/c'],
        rows.map(function (r) { return [dmy(r.fto_date), r.k, r.head, r.txn, r.amt, r.txn_ok, r.amt_ok, r.txn_rej, r.amt_rej, r.amt_net, r.invalid]; }));
    });
    body.appendChild(cb);
  }

  // ---------------- FTO waiting for sign + who was not paid + payment per wage list ----------------
  function ftoDay(fto) { var m = String(fto || '').match(/PAYREQ(\d{2})(\d{2})(\d{4})/i); return m ? m[3] + '-' + m[2] + '-' + m[1] : ''; }
  function daysSince(iso) { if (!iso) return ''; var d = Math.floor((Date.now() - new Date(iso + 'T00:00:00+05:30').getTime()) / 864e5); return d < 0 ? 0 : d; }
  function table(heads, rows, cells) {
    var tw = el('div', null, 'tw'), tb = el('table', null, 'ltab'), hr = el('tr');
    heads.forEach(function (h) { hr.appendChild(el('th', h)); }); tb.appendChild(hr);
    rows.forEach(function (r) { var tr = el('tr'); cells(r).forEach(function (c) { tr.appendChild(el('td', c[0], c[1] || '')); }); tb.appendChild(tr); });
    tw.appendChild(tb); return tw;
  }
  function drawFtox(body) {
    var x = T.ftox; if (!x || x.error) return;
    var sign = objs(x.sign || {}), wl = objs(x.wl || {}), rej = objs(x.rej || {});
    if (!sign.length && !wl.length && !rej.length) return;
    var at = x.at || {};
    // 1) FTOs waiting at 1st / 2nd sign (portal gives one line per FTO + budget head: joined here)
    var g = {}, list = [];
    sign.forEach(function (r) {
      var k = r.stage + r.fto, o = g[k];
      if (!o) { o = g[k] = { stage: r.stage, fto: r.fto, day: ftoDay(r.fto), sign_date: r.sign_date, txn: 0, amt: 0 }; list.push(o); }
      o.txn += +r.txn || 0; o.amt += +r.amt || 0;
    });
    list.sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
    var c1 = list.filter(function (o) { return o.stage === 's1'; }).length, c2 = list.length - c1;
    body.appendChild(el('div', list.length ? '⏳ Waiting for signature: ' + n(list.length) + ' FTO (1st sign ' + n(c1) + ' · 2nd sign ' + n(c2) + ')' : '✅ No FTO waiting for signature', 'sec'));
    if (list.length) body.appendChild(table(['Waiting for', 'FTO no', 'FTO date', 'Days', 'Txn', 'Amount'], list, function (o) {
      var d = daysSince(o.day);
      return [[o.stage === 's1' ? '1st sign' : '2nd sign'], [o.fto, 'mono'], [dmy(o.day)], [d === '' ? '—' : n(d), d >= 3 ? 'bad' : ''], [n(o.txn)], [rs(o.amt)]];
    }));
    if (at.sign) body.appendChild(el('div', 'Checked ' + when(at.sign.at), 'mut'));
    // 2) workers not paid: rejected by bank, or still pending
    var nr = 0, np = 0, ar = 0, ap = 0;
    rej.forEach(function (r) { if (/reject|fail|return/i.test(r.status)) { nr++; ar += +r.amt || 0; } else { np++; ap += +r.amt || 0; } });
    if (rej.length) {
      body.appendChild(el('div', '⚠ Not paid: rejected ' + n(nr) + (ar ? ' (' + rs(ar) + ')' : '') + ' · signed, not credited yet ' + n(np) + (ap ? ' (' + rs(ap) + ')' : ''), 'sec'));
      rej.sort(function (a, b) { return String(b.txn_date).localeCompare(String(a.txn_date)) || String(a.name).localeCompare(String(b.name)); });
      body.appendChild(table(['Name', 'Job card', 'WL no', 'Amount', 'Status', 'Reason', 'Txn date', 'FTO no'], rej, function (r) {
        return [[r.name, 'nm'], [r.jc, 'mono'], [r.wl, 'mono'], [rs(r.amt)], [r.status || 'Signed, not credited', /reject|fail|return/i.test(r.status) ? 'bad' : ''], [r.reason || '—', 'nm'], [dmy(r.txn_date)], [r.fto, 'mono']];
      }));
      var cb = el('button', '⭳ Not paid (CSV)', 'btn sm more'); cb.type = 'button';
      cb.addEventListener('click', function () {
        T.ctx.csv('Not_paid_' + T.ctx.name, ['Name', 'Job card', 'WL no', 'Amount', 'Status', 'Reason', 'Txn date', 'FTO no'],
          rej.map(function (r) { return [r.name, r.jc, r.wl, r.amt, r.status || 'Signed, not credited', r.reason, dmy(r.txn_date), r.fto]; }));
      });
      body.appendChild(cb);
    }
    // 3) payment per wage list
    if (wl.length) {
      var paid = 0, amt = 0; wl.forEach(function (r) { paid += +r.n_ok || 0; amt += +r.amt_ok || 0; });
      body.appendChild(el('div', '💰 Paid per wage list: ' + n(paid) + ' payments · ' + rs(amt), 'sec'));
      var q = el('input'); q.type = 'search'; q.placeholder = 'Search WL no / FTO no'; q.value = T.wq; q.className = 'srch';
      var box = el('div'); body.appendChild(q); body.appendChild(box);
      var paint = function () {
        box.innerHTML = '';
        var s = T.wq.toUpperCase(), sel = wl.filter(function (r) { return !s || String(r.wl).toUpperCase().indexOf(s) >= 0 || String(r.fto).toUpperCase().indexOf(s) >= 0; });
        sel.sort(function (a, b) { return String(b.last).localeCompare(String(a.last)) || String(b.wl).localeCompare(String(a.wl)); });
        box.appendChild(table(['WL no', 'Workers', 'Paid', 'Rejected', 'Not credited yet', 'Bank date', 'FTO no'], sel.slice(0, T.wlimit), function (r) {
          return [[r.wl, 'mono'], [n(r.n)], [n(r.n_ok) + (r.amt_ok ? ' · ' + rs(r.amt_ok) : ''), r.n_ok ? 'ok' : ''], [n(r.n_rej) + (r.amt_rej ? ' · ' + rs(r.amt_rej) : ''), r.n_rej ? 'bad' : ''],
            [n(r.n_pend) + (r.amt_pend ? ' · ' + rs(r.amt_pend) : '')], [dmy(r.last)], [r.fto, 'mono']];
        }));
        if (sel.length > T.wlimit) { var m = el('button', 'Show more', 'btn sm more'); m.type = 'button'; m.addEventListener('click', function () { T.wlimit += 500; paint(); }); box.appendChild(m); }
      };
      q.addEventListener('input', function () { T.wq = q.value.trim(); T.wlimit = 300; paint(); });
      paint();
      var cw = el('button', '⭳ Wage list payment (CSV)', 'btn sm more'); cw.type = 'button';
      cw.addEventListener('click', function () {
        T.ctx.csv('WL_payment_' + T.ctx.name, ['WL no', 'FTO no', 'Workers', 'Paid', 'Paid amount', 'Rejected', 'Rejected amount', 'Not credited', 'Not credited amount', 'Bank date'],
          wl.map(function (r) { return [r.wl, r.fto, r.n, r.n_ok, r.amt_ok, r.n_rej, r.amt_rej, r.n_pend, r.amt_pend, dmy(r.last)]; }));
      });
      body.appendChild(cw);
    }
  }

  // ---------------- block: FTO status + delay (all GPs of the block) ----------------
  function drawBlk(body) {
    var d = T.blk, f = objs(d.fto_blk || {}), dl = objs(d.delay || {}), at = d.at || {}, me = String(T.ctx.name || '').toUpperCase();
    $('payAt').textContent = 'Updated ' + when((at.fto_blk || at.delay || {}).at);
    if (!f.length && !dl.length) { body.appendChild(el('div', 'No block data yet.', 'mut')); return; }
    var by = {};
    f.forEach(function (r) { (by[r.gp_name] = by[r.gp_name] || { gp: r.gp_name }).f = r; });
    dl.forEach(function (r) { (by[r.gp_name] = by[r.gp_name] || { gp: r.gp_name }).d = r; });
    body.appendChild(el('div', 'FTO = portal R8.1.1 (this financial year). Late = portal R14.3 Delay Monitoring, number of MRs past each deadline.', 'mut'));
    var tw = el('div', null, 'tw'), tb = el('table', null, 'ltab'), hr = el('tr');
    ['GP', 'FTOs', '1st sign pending', '2nd sign pending', 'Bank pending (txn)', 'Rejected (txn)', 'Late: attendance T+1', 'MB T+4', 'WL T+5', '1st sign T+6', '2nd sign T+7'].forEach(function (h) { hr.appendChild(el('th', h)); });
    tb.appendChild(hr);
    var tot = { gp: 'Total', f: {}, d: {} };
    Object.keys(by).sort().forEach(function (k) {
      var x = by[k], a = x.f || {}, b = x.d || {};
      ['total', 's1_pend', 's2_pend', 'pend_txn', 'r_rej'].forEach(function (c) { tot.f[c] = (tot.f[c] || 0) + (+a[c] || 0); });
      ['att_t1', 'mb_t4', 'wl_t5', 'sig1_t6', 'sig2_t7'].forEach(function (c) { tot.d[c] = (tot.d[c] || 0) + (+b[c] || 0); });
      tb.appendChild(blkRow(x, k === me));
    });
    var tr = blkRow(tot, false); tr.className = 'allrow'; tb.appendChild(tr);
    tw.appendChild(tb); body.appendChild(tw);
    var tr2 = (d.delay && d.delay.trend) || [];
    if (tr2.length > 1) {
      var last = tr2.slice(-7);
      body.appendChild(el('div', 'Block total late MRs, last ' + last.length + ' days: ' + last.map(function (r) { return dmy(r[0]).slice(0, 5) + ' ' + n((+r[1] || 0) + (+r[2] || 0) + (+r[3] || 0) + (+r[4] || 0) + (+r[5] || 0)); }).join(' · '), 'mut'));
    }
  }
  function blkRow(x, mine) {
    var a = x.f || {}, b = x.d || {}, tr = el('tr');
    var name = el('td', x.gp); if (mine) name.style.fontWeight = '800'; tr.appendChild(name);
    [[a.total], [a.s1_pend, 1], [a.s2_pend, 1], [a.pend_txn], [a.r_rej, 1], [b.att_t1, 1], [b.mb_t4, 1], [b.wl_t5, 1], [b.sig1_t6, 1], [b.sig2_t7, 1]].forEach(function (v) {
      tr.appendChild(el('td', v[0] == null ? '—' : n(v[0]), v[1] && +v[0] > 0 ? 'bad' : ''));
    });
    if (mine) tr.style.background = '#fff7ed';
    return tr;
  }

  window.ReportPay = { show: show };
})();
