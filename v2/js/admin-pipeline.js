/* =====================================================================
   Admin panel — "💸 Pipeline" tab (SQL v217).
   Where the money is stuck, per GP:
     ① MR fill due        PBA MRs ended but not filled (IAY Tracker)
     ② Wage List pending  works on the portal's Generate Wagelist page (K-Desk saw them)
     ③ Send pending       wage lists on the portal's Send Wagelist For Payment page
     ④ Sent               wage lists K-Desk sent for payment (last 7 days)
     ⑤ Paid / Rejected    FTO worker-wise result per WL (D1 fto_wl, Pi reads the FTO transaction pages)
     ⏸ Hold               (v245) IAY wage lists of workers without ABPS: K-Desk never sends them; Admin can release / hold
   plus every live demand list with its Demand / Allocation result and the step its work is at now.
   Kept in its own file so admin.js stays as it is.
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('tab-pipeline') || !SB) return;

  var COLORS = ['#f59e0b', '#ec4899', '#0f766e', '#3b82f6', '#22c55e'];
  var pp = { gp: null, data: null, mode: 'all', open: '', holdView: 'held' };
  // 2026-12-06 (Koushik): PBA MRs have no e-MB amount → the money K-Desk "Payment only" saved on the MR (SQL v251, amt). No estimate.
  function mrAmt(x) { return Number(x.tot) > 0 ? Number(x.tot) : Number(x.amt) > 0 ? Number(x.amt) : 0; }

  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function loading(text) { $('loadingText').textContent = text || 'Loading...'; $('loading').classList.toggle('show', !!text); }
  function status(msg, kind) { var s = $('status'); s.textContent = msg || ''; s.className = 'status' + (msg ? ' show ' + (kind || 'info') : ''); if (msg) window.scrollTo({ top: 0, behavior: 'smooth' }); }
  function missing(e) { return e && (e.status === 404 || /admin_pipeline/.test(e.message || '')); }
  function errText(e) {
    if (missing(e)) return 'Run supabase/2026-11-16_payment_pipeline_v217.sql in Supabase → SQL Editor first.';
    var map = { NOT_AUTHORIZED: 'You are not allowed to do this.', NETWORK: 'Could not reach the server. Check the internet connection.' };
    return map[e && e.code] || (e && e.message) || String(e);
  }
  function money(n) { return '₹' + Math.round(Number(n || 0)).toLocaleString('en-IN'); }
  function fmtAt(s) { if (!s) return '—'; var d = new Date(s); return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); }
  function fmtDay(s) { if (!s) return '—'; var d = new Date(s); return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }); }
  function mrPeriod(x) { return x.from ? fmtDay(x.from) + ' – ' + fmtDay(x.to) : fmtDay(x.to); }   // v260: MR from – to
  function ageDays(s) { return s ? (Date.now() - new Date(s).getTime()) / 864e5 : Infinity; }
  function shortCode(c) { return String(c || '').replace(/^\d{10}\//, '…/'); }
  function shortWl(w) { return String(w || '').replace(/^\d+WL/i, 'WL'); }
  function isPba(code) { return /\/IAY\//i.test(code || ''); }
  function copyGps(dstId) {
    var src = $('phGp'), dst = $(dstId), keep = dst.value;
    dst.innerHTML = src.innerHTML; dst.disabled = src.disabled;
    dst.value = keep || src.value; if (!dst.value) dst.value = src.value;
  }
  function gp() { return Number($('ppGp').value) || null; }
  // Job Card prefix of a GP id, from the admin GP list text "Name (WB-08-005-014)"
  function prefixFor(g) {
    var o = [].filter.call(($('phGp') || $('ppGp')).options, function (x) { return Number(x.value) === g; })[0];
    var m = o && o.textContent.match(/\((WB-[\w-]+)\)/i); return m ? m[1].toUpperCase() : '';
  }
  // 2026-12-26 (Koushik): Muster Track dropped (kept failing, showed old data) → 'mr' is not read; FTO + block stay.
  // 2026-12-06: Muster Track + FTO result from Cloudflare D1 (Report 💳 Payment data). null when not there.
  function loadPay(g) {
    var pre = prefixFor(g); if (!pre || !SB.payReport) return Promise.resolve(null);
    var no = function () { return null; };
    return Promise.all([Promise.resolve(null), SB.payReport('ftox', pre).catch(no), SB.payReport('block', pre).catch(no)])
      .then(function (a) { return a[0] || a[1] || a[2] ? { mr: a[0], ftox: a[1], blk: a[2], gpName: gpNameFor(g) } : null; });
  }
  function gpNameFor(g) {
    var o = [].filter.call(($('phGp') || $('ppGp')).options, function (x) { return Number(x.value) === g; })[0];
    return o ? o.textContent.replace(/\s*\(.*$/, '').trim() : '';
  }
  function wlKey(w) { var s = String(w || '').toUpperCase().replace(/\s+/g, ''); var m = s.match(/WL\d+$/); return m ? m[0] : s; }
  function objRows(d) { var f = (d && d.fields) || []; return ((d && d.rows) || []).map(function (r) { var o = {}; f.forEach(function (k, i) { o[k] = r[i]; }); return o; }); }

  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var on = b.dataset.tab === 'pipeline';
      $('tab-pipeline').classList.toggle('hidden', !on);
      if (on) { copyGps('ppGp'); load(); }
    });
  });
  $('ppGp').addEventListener('change', load);

  // Today page (admin-shell.js): the same step numbers for one GP, All works, without touching this tab
  window.AdminPipeline = {
    summary: function (g) {
      var mrs = SB.rpc('admin_pipeline_mrs', { p_gp_id: g }).then(function (x) { return x || null; }, function () { return null; });
      var pay = loadPay(g), holds = loadHolds(g);
      var blocked = SB.rpc('admin_wl_blocked', { p_gp_id: g }).then(function (x) { return x || []; }, function () { return null; });
      return SB.rpc('admin_pipeline', { p_gp_id: g }).then(function (d) {
        return Promise.all([mrs, pay, holds, blocked]).then(function (a) {
          var r = a[0]; (d = d || {}).mrRep = r; d.pay = a[1]; d.holds = a[2];
          var bl = a[3];
          var m = model(d, 'all'), rep = m.rep, iay = m.iay;
          // Today page: the oldest "MR period ended" date, for "period শেষ N দিন আগে"
          var fillOldest = null;
          m.mrRows.forEach(function (x) { if ((x.s === 'fill_pending' || x.s === 'fill_today') && x.to && (!fillOldest || x.to < fillOldest)) fillOldest = x.to; });
          // v276: the MR-wise report is the main count of works with a WL pending; the portal's last read sits beside it
          var wlRows = m.mrRows.filter(function (x) { return x.s === 'wl_pending'; });
          // 2026-12-28 Today page: On Hold, A/C held back, bank rejected, PBA MR fill
          var amtOf = {}; m.send.items.forEach(function (x) { if (x.amt != null) amtOf[String(x.wl).toUpperCase()] = Number(x.amt); });
          var holdAmt = sum(m.hold.held, function (x) { return amtOf[String(x.wl).toUpperCase()] != null ? amtOf[String(x.wl).toUpperCase()] : x.amt; });
          var acSeen = {};
          (bl || []).forEach(function (w) { (w.people || []).forEach(function (p) { if (!p.updated) acSeen[p.jc + '|' + p.ap] = 1; }); });
          var pbaRows = m.mrRows.filter(function (x) { return (x.s === 'fill_pending' || x.s === 'fill_today') && isPba(x.code); });
          return {
            hold: m.hold.missing ? null : m.hold.held.length, holdAmt: holdAmt,
            sendFreeAmt: sum(m.send.items, function (x) { return x.hold ? 0 : x.amt; }),
            ac: bl ? Object.keys(acSeen).length : null,
            rej: m.pay.paid.length ? sum(m.pay.paid, function (x) { return x.n_rej; }) : null,
            rejAmt: sum(m.pay.paid, function (x) { return x.amt_rej; }),
            pbaFill: rep ? pbaRows.length : (iay.fill_due || 0),
            ftoAt: m.pay.ftoAt || null,
            fill: rep ? m.cnt('fill_today') + m.cnt('fill_pending') : (iay.fill_due || 0), fillPbaOnly: !rep,
            fillToday: rep ? m.cnt('fill_today') : (iay.fill_today || 0), fillOldest: fillOldest,
            emb: rep ? m.cnt('emb') + m.cnt('verify') : null,
            gen: rep ? uniq(wlRows.map(function (x) { return String(x.code).toUpperCase(); })).length : null,
            genPeriods: rep ? uniq(wlRows.map(function (x) { return String(x.code).toUpperCase() + '|' + x.from + '|' + x.to; })).length : null,
            genPortal: m.gen.at ? m.gen.items.length : null,
            send: m.send.at ? m.send.items.length : null,
            sendAmt: sum(m.send.items, function (x) { return x.amt; }),
            sent: m.sent.length, sentAmt: sum(m.sent, function (x) { return x.amt; }),
            at: { rep: rep && typeof rep.at === 'string' ? rep.at : null, gen: m.gen.at, send: m.send.at, iay: iay.report_at }
          };
        });
      });
    },
    // Today page buttons: open the pipeline page with this step's list showing
    open: function (key, mode) {
      pp.mode = mode || 'all'; pp.open = key; pp.holdView = 'held'; pp.scroll = key;
      [].forEach.call($('ppMode').querySelectorAll('button'), function (x) { x.classList.toggle('on', x.dataset.m === pp.mode); });
      window.AdminShell.go('pipeline');
    }
  };
  $('ppRefresh').addEventListener('click', load);
  $('ppXlsx').addEventListener('click', downloadAll);
  [].forEach.call($('ppMode').querySelectorAll('button'), function (b) {
    b.addEventListener('click', function () {
      pp.mode = b.dataset.m;
      [].forEach.call($('ppMode').querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
      render();
    });
  });

  function load() {
    var g = gp(); if (!g) return;
    pp.gp = g; loading('Loading pipeline...');
    // v220: MR-wise report (R4.2 + R4.4) — optional, ignored when the SQL is not run yet
    var mrs = SB.rpc('admin_pipeline_mrs', { p_gp_id: g }).then(function (x) { return x || null; }, function () { return null; });
    // v245: ⏸ Hold list (IAY wage lists without ABPS) — { missing: true } when the SQL is not run yet
    var holds = loadHolds(g), pay = loadPay(g);
    // v274: works K-Desk tried but the portal held back for accounts ([] when the SQL is not run yet)
    var blocked = SB.rpc('admin_wl_blocked', { p_gp_id: g }).then(function (x) { return x || []; }, function () { return []; });
    // v275: what K-Desk did with each sent work ({} when the SQL is not run yet)
    var kdres = SB.rpc('admin_wl_results', { p_gp_id: g }).then(function (x) { return x || {}; }, function () { return {}; });
    // v276: notes on working periods (null when the SQL is not run yet → no Note button)
    var notes = SB.rpc('admin_wl_notes', { p_gp_id: g }).then(function (x) { return x || []; }, function () { return null; });
    var sendNotes = SB.rpc('admin_wl_date_notes', { p_gp_id: g }).then(function (x) { return x || []; }, function () { return null; });   // v277
    // v278: open "Send to K-Desk" jobs of wage lists and their results (null when the SQL is not run yet → no ticks)
    var sendJobs = SB.rpc('admin_send_jobs', { p_gp_id: g }).then(function (x) { return x || { jobs: [], results: {} }; }, function () { return null; });
    SB.rpc('admin_pipeline', { p_gp_id: g }).then(function (d) {
      return mrs.then(function (r) { (d = d || {}).mrRep = r; return holds; }).then(function (h) { d.holds = h; return pay; }).then(function (p) { d.pay = p; return blocked; }).then(function (b) { d.blocked = b; return kdres; }).then(function (k) { d.kdres = k; return notes; }).then(function (n) { d.wlNotes = n; return sendNotes; }).then(function (n) { d.sendNotes = n; return sendJobs; }).then(function (j) { d.sendJobs = j; return d; });
    }).then(function (d) {
      loading(''); if (pp.gp !== g) return;
      $('ppSetup').textContent = ''; pp.data = d || {}; render();
    }, function (e) {
      loading(''); pp.data = null; render();
      if (missing(e)) { $('ppSetup').textContent = '⚠ ' + errText(e); return; }
      if (!e || !e.authLost) status(errText(e), 'err');
    });
  }

  function loadHolds(g) {
    return SB.rpc('admin_wl_holds', { p_gp_id: g }).then(function (x) { return x || { items: [] }; },
      function (e) { return { missing: true, err: e }; });
  }
  function reloadHolds() {
    var g = pp.gp; if (!g || !pp.data) return Promise.resolve();
    return loadHolds(g).then(function (h) { if (pp.gp === g && pp.data) { pp.data.holds = h; render(); } });
  }

  /* ---------------------- working out each step ---------------------- */
  function model(data, mode) {
    mode = mode || pp.mode;
    var d = data || pp.data || {}, pba = mode === 'pba', other = mode === 'other';
    function want(isP) { return pba ? !!isP : other ? !isP : true; }   // All / PBA / Other
    var wls = d.wls || [], byWl = {}, byCode = {}, pbaWl = {};
    (d.pba_wls || []).forEach(function (w) { pbaWl[String(w).toUpperCase()] = 1; });   // v218: PBA by WL number
    function wlPba(wl, code) { return isPba(code) || !!pbaWl[String(wl || '').toUpperCase()]; }
    wls.forEach(function (w) {
      var k = String(w.wl).toUpperCase(); byWl[k] = w;
      if (w.code) (byCode[String(w.code).toUpperCase()] = byCode[String(w.code).toUpperCase()] || []).push(w);
    });
    var gen = { items: [], at: null, scopes: [] }, send = { items: [], at: null, scopes: [] };
    (d.snaps || []).forEach(function (s) {
      var t = s.kind === 'wl_gen' ? gen : send;
      t.scopes.push({ scope: s.scope, at: s.at, n: s.n });
      if (!t.at || s.at > t.at) t.at = s.at;
      (s.items || []).forEach(function (x) { t.items.push(Object.assign({ scope: s.scope }, x)); });
    });
    gen.items = gen.items.filter(function (x) { return want(isPba(x.code)); });
    send.items = send.items.map(function (x) {
      var w = byWl[String(x.wl).toUpperCase()] || {};
      var c = (d.wl_caste || {})[String(x.wl).toUpperCase()] || {};     // v219: amount from ⚖ WL Caste
      var r = ((d.mrRep || {}).wl_code || {})[String(x.wl).toUpperCase()] || {};   // v221: work code from the MR-wise report
      var o = Object.assign({ code: w.code || r.code || '', name: r.name || '', date: w.date || c.date || '', n: w.n != null ? w.n : c.n }, x);
      if (o.amt == null && w.amt != null) { o.amt = Number(w.amt); o.amtFrom = 'wlv'; }   // 2026-12-07: K-Desk View Wagelist read (v253)
      if (o.amt == null && c.amt != null) { o.amt = Number(c.amt); o.amtFrom = 'wlc'; }
      return o;
    }).map(function (x) { x.pba = wlPba(x.wl, x.code); return x; });
    // 2026-12-06 (Koushik): a WL the portal's Muster Track shows past "send" is no longer the GP's work → out of ③, into ⏳
    var pay = waiting(d, send.items, wlPba);
    send.items = send.items.filter(function (x) { return !pay.sent[wlKey(x.wl)] && want(x.pba); });
    pay.wait = pay.wait.filter(function (x) { return want(x.pba); });
    pay.paid = pay.paid.filter(function (x) { return want(x.pba); });
    var weekAgo = Date.now() - 7 * 864e5;
    var sent = wls.filter(function (w) { return w.stage === 'sent' && w.sent_at && new Date(w.sent_at).getTime() >= weekAgo && want(wlPba(w.wl, w.code)); });
    // 2026-12-06 (Koushik): WLs sent by hand on the portal are not seen by K-Desk → also count Muster Track "sent" WLs
    // whose wage list was made in the last 7 days (portal gives no send date)
    var seenSent = {}; sent.forEach(function (w) { seenSent[wlKey(w.wl)] = 1; });
    var weekDay = new Date(weekAgo).toISOString().slice(0, 10);
    pay.wait.forEach(function (w) { if (w.wl_date && w.wl_date >= weekDay && !seenSent[wlKey(w.wl)]) sent.push({ wl: w.wl, code: w.code, amt: w.amt, wl_date: w.wl_date, mt: true }); });
    // MR-wise report: rows still to move, filtered by mode; per work code the earliest open stage
    var rep = d.mrRep || null, mrRows = [], mrByCode = {}, ORDER = { emb: 1, verify: 2, fill_pending: 3, fill_today: 3, wl_pending: 4 };   // v238: e-MB → verify → fill → WL
    if (rep) {
      mrRows = (rep.rows || []).filter(function (x) { return want(isPba(x.code)); });
      (rep.rows || []).forEach(function (x) { var k = String(x.code).toUpperCase(); if (!mrByCode[k] || ORDER[x.s] < ORDER[mrByCode[k]]) mrByCode[k] = x.s; });
    }
    function cnt(st) { var c = rep && rep.counts && rep.counts[st]; return c ? (pba ? c.pba || 0 : other ? (c.all || 0) - (c.pba || 0) : c.all || 0) : 0; }
    // v245: ⏸ Hold (IAY = PBA only, so nothing under "Other")
    var hd = d.holds || null, hold = { missing: !hd || !!hd.missing, all: [], held: [], sendHeld: [], send_at: hd && hd.send_at, map: {}, people: [], notes: {}, unverified: 0 };
    if (hd && !hd.missing && !other) {
      hold.all = hd.items || [];
      hold.held = hold.all.filter(function (x) { return x.held; });
      hold.held.forEach(function (x) { hold.map[String(x.wl).toUpperCase()] = x; });
      hold.notes = hd.notes || {};
      hold.people = holdPeople(hold.held, hold.notes);
      hold.unverified = hold.held.filter(function (x) { return x.verdict === 'unverified'; }).length;
    }
    send.items.forEach(function (x) { x.hold = hold.map[String(x.wl).toUpperCase()] || null; });
    hold.sendHeld = send.items.filter(function (x) { return x.hold; });
    return { d: d, iay: d.iay || {}, rep: rep, mrRows: mrRows, mrByCode: mrByCode, cnt: cnt, gen: gen, send: send, sent: sent, byWl: byWl, byCode: byCode, hold: hold, pay: pay };
  }

  // Muster Track rows (D1) → per WL: sent? where waiting? + FTO worker-wise result per WL
  var WAIT_TXT = { fund: ['FTO not made yet', 't1'], sign1: ['1st sign pending', 't2'], sign2: ['2nd sign pending', 't3'], other: ['At bank / other', 'dim'] };
  function waiting(d, sendItems, wlPba) {
    var out = { has: false, at: null, ftoAt: null, sent: {}, wait: [], paid: [], sign: { s1: { n: null, amt: 0, age: null, list: [] }, s2: { n: null, amt: 0, age: null, list: [] } }, blk: null, week: null }, p = d.pay;
    if (!p) return out;
    var amt = {}, wlc = d.wl_caste || {};
    sendItems.forEach(function (x) { if (x.amt != null) amt[wlKey(x.wl)] = x.amt; });
    (d.wls || []).forEach(function (w) { if (amt[wlKey(w.wl)] == null && w.amt != null) amt[wlKey(w.wl)] = Number(w.amt); });   // 2026-12-07: K-Desk View Wagelist
    Object.keys(wlc).forEach(function (k) { if (amt[wlKey(k)] == null && wlc[k] && wlc[k].amt != null) amt[wlKey(k)] = Number(wlc[k].amt); });
    if (p.mr) {
      out.has = true;
      var at = p.mr.at || {}; out.at = at['mr:pending'] && at['mr:pending'].at;
      var by = {};
      objRows(p.mr).forEach(function (r) {
        if (!r.wl_no) return;
        var st = r.kind === 'done' ? 'done' : r.stage;
        var past = st === 'done' || st === 'sign1' || st === 'sign2' || st === 'other' || !!r.fto_no;
        if (!past) return;
        var k = wlKey(r.wl_no); out.sent[k] = 1;
        if (st === 'done') return;
        var w = by[k] || (by[k] = { wl: r.wl_no, code: r.work_code, mrs: 0, days: 0, fto: '', st: 'other', wl_date: r.wl_date });
        w.mrs++;
        if ((r.stage_days || 0) > w.days) w.days = r.stage_days || 0;
        if (r.fto_no) w.fto = r.fto_no;
        w.st = st === 'sign1' && !w.fto ? 'fund' : st === 'sign1' || st === 'sign2' ? st : 'other';
      });
      out.wait = Object.keys(by).map(function (k) { var w = by[k]; w.amt = amt[k] != null ? amt[k] : null; w.pba = wlPba(w.wl, w.code); return w; })
        .sort(function (a, b) { return b.days - a.days; });
    }
    // FTOs waiting for a signature (one row per FTO + head on the portal → count FTOs)
    if (p.ftox && p.ftox.sign) {
      var sg = {};
      objRows(p.ftox.sign).forEach(function (r) {
        var k = r.stage + '|' + r.fto, x = sg[k] || (sg[k] = { stage: r.stage, fto: r.fto, txn: 0, amt: 0 });
        x.txn += Number(r.txn) || 0; x.amt += Number(r.amt) || 0;
      });
      Object.keys(sg).forEach(function (k) {
        var x = sg[k], o = out.sign[x.stage]; if (!o) return;
        var m = String(x.fto).match(/PAYREQ(\d{2})(\d{2})(\d{4})/i); x.date = m ? m[3] + '-' + m[2] + '-' + m[1] : '';
        x.days = daysSince(x.date);
        o.n = (o.n || 0) + 1; o.amt += x.amt; o.list.push(x); if (x.days != null && (o.age == null || x.days > o.age)) o.age = x.days;
      });
      ['s1', 's2'].forEach(function (s) { if (out.sign[s].n == null) out.sign[s].n = 0; });
    }
    // FTO block summary (FY, per GP, one snapshot a day): this GP's row + the row ~7 days back
    if (p.blk && p.blk.fto_blk && p.gpName) {
      var fb = p.blk.fto_blk, want = p.gpName.toUpperCase().replace(/[^A-Z0-9]/g, '');
      var find = function (rows) { var f = fb.fields; var r = (rows || []).filter(function (x) { return String(x[0]).toUpperCase().replace(/[^A-Z0-9]/g, '') === want; })[0];
        if (!r) return null; var o = {}; f.forEach(function (k, i) { o[k] = r[i]; }); return o; };
      out.blk = find(fb.rows);
      var wk = fb.week ? find(fb.week.rows) : null;
      if (out.blk && wk) out.week = Math.max(0, ((out.blk.done_txn || 0) + (out.blk.part_txn_ok || 0)) - ((wk.done_txn || 0) + (wk.part_txn_ok || 0)));
    }
    if (p.ftox && p.ftox.wl) {
      var fa = p.ftox.at || {}; out.ftoAt = fa.ftox && fa.ftox.at;
      var pw = {};
      objRows(p.ftox.wl).forEach(function (r) {
        var k = wlKey(r.wl), w = pw[k] || (pw[k] = { wl: r.wl, fto: r.fto, n: 0, n_ok: 0, amt_ok: 0, n_rej: 0, amt_rej: 0, n_pend: 0, amt_pend: 0, last: '' });
        ['n', 'n_ok', 'amt_ok', 'n_rej', 'amt_rej', 'n_pend', 'amt_pend'].forEach(function (f) { w[f] += Number(r[f]) || 0; });
        if (r.last > w.last) w.last = r.last;
      });
      out.paid = Object.keys(pw).map(function (k) { var w = pw[k]; w.pba = wlPba(w.wl, ''); return w; })
        .sort(function (a, b) { return (b.n_rej + b.n_pend) - (a.n_rej + a.n_pend) || String(b.last).localeCompare(String(a.last)); });
    }
    return out;
  }

  function sentFrom(a) {
    var k = a.filter(function (x) { return !x.mt; }).length, p = a.length - k;
    return [k ? k + ' by K-Desk Send run' : '', p ? p + ' sent on the portal (Muster Track; WL made in last 7 days)' : ''].filter(Boolean).join(' · ');
  }
  function waitSplit(a) {
    var c = {}; a.forEach(function (x) { c[x.st] = (c[x.st] || 0) + 1; });
    return ['fund', 'sign1', 'sign2', 'other'].filter(function (k) { return c[k]; }).map(function (k) { return c[k] + ' ' + WAIT_TXT[k][0]; }).join(' · ') || 'none';
  }
  function sum(a, f) { return a.reduce(function (t, x) { return t + (Number(f(x)) || 0); }, 0); }
  function uniq(a) { var o = {}; a.forEach(function (x) { o[x] = 1; }); return Object.keys(o); }

  function render() {
    var stepsBox = $('ppSteps'), bar = $('ppBar');
    stepsBox.innerHTML = ''; bar.innerHTML = ''; $('ppBarText').textContent = ''; $('ppFresh').innerHTML = '';
    if (!pp.data) return;
    var m = model(), iay = m.iay;
    var held = m.gen.items.filter(function (x) { return x.held > 0; });
    var sendAmt = sum(m.send.items, function (x) { return x.amt; }), sendKnown = m.send.items.filter(function (x) { return x.amt != null; }).length;
    var sentAmt = sum(m.sent, function (x) { return x.amt; });
    var iayWhen = iay.report_at ? ' · IAY Tracker ' + fmtDay(iay.report_at) : '';

    var rep = m.rep, repWhen = rep ? ' · MR report ' + fmtAt(rep.at) : '';
    var waitAmt = sum(m.pay.wait, function (x) { return x.amt; });
    var wlRows = m.mrRows.filter(function (x) { return x.s === 'wl_pending'; });
    var wlAmt = sum(wlRows, mrAmt), wlPay = wlRows.filter(function (x) { return !(Number(x.tot) > 0) && Number(x.amt) > 0; }).length;
    var wlNoAmt = wlRows.filter(function (x) { return isPba(x.code) && !mrAmt(x); }).length;
    // 2026-12-06 redesign (Koushik, unslop): one route from MR to the bank + a register grouped by who has the work now
    var R = route(m, { held: held, sendAmt: sendAmt, sendKnown: sendKnown, wlAmt: wlAmt, wlPay: wlPay, wlNoAmt: wlNoAmt, waitAmt: waitAmt, repWhen: repWhen, iayWhen: iayWhen });
    drawRoute(bar, R);
    $('ppBarText').textContent = '';
    drawRegister(stepsBox, R, m);
    if (pp.scroll) { var to = document.getElementById('pr-row-' + pp.scroll); pp.scroll = ''; if (to) to.scrollIntoView({ block: 'start' }); }

    // freshness
    var f = $('ppFresh'), lines = [];
    function seen(label, at) { var old = ageDays(at) > 2; return label + ': <span class="' + (old ? 'old' : '') + '">' + (at ? fmtAt(at) + (old ? ' (old)' : '') : 'never') + '</span>'; }
    lines.push(seen('K-Desk last read Generate Wagelist', m.gen.at));
    lines.push(seen('Send Wagelist For Payment', m.send.at));
    lines.push(seen('MR-wise report', rep && rep.at));
    lines.push(seen('IAY Tracker report', iay.report_at));
    if (m.pay.has) lines.push(seen('Muster Track (Pi)', m.pay.at));
    f.innerHTML = lines.join(' · ') + '<br>To update: open those two portal pages with K-Desk (logged in to Gram Setu). Nothing is clicked on the portal; K-Desk only reads the lists.';

  }

  /* ---------------------- route + register (2026-12-06) ---------------------- */
  function daysSince(d) { if (!d) return null; var t = new Date(String(d).slice(0, 10) + 'T00:00:00'); return isNaN(t) ? null : Math.max(0, Math.floor((Date.now() - t.getTime()) / 864e5)); }
  function oldestTo(rows, keys) { var o = null; rows.forEach(function (x) { if (keys.indexOf(x.s) >= 0 && x.to && (!o || x.to < o)) o = x.to; }); return daysSince(o); }
  function nf(n) { return n == null ? '—' : Number(n).toLocaleString('en-IN'); }
  function route(m, o) {
    var rep = m.rep, iay = m.iay, w = m.pay.wait, P = m.pay;
    function wc(st) { return w.filter(function (x) { return x.st === st; }); }
    function maxDays(a) { return a.reduce(function (t, x) { return Math.max(t, x.days || 0); }, 0) || null; }
    var fund = wc('fund'), s1w = wc('sign1'), s2w = wc('sign2'), oth = wc('other');
    var bankN = sum(P.paid, function (x) { return x.n_pend; }), bankWl = P.paid.filter(function (x) { return x.n_pend > 0; }).length;
    var rejN = sum(P.paid, function (x) { return x.n_rej; }), rejAmt = sum(P.paid, function (x) { return x.amt_rej; });
    var b = P.blk;   // FTO block summary row of this GP (FY), from the Pi
    var genMr = rep ? m.cnt('wl_pending') : (pp.mode !== 'other' ? iay.wl_wait || 0 : null);
    var rows = [
      { g: 'gp', key: 'emb', label: 'e-MB & AE verification pending', title: 'e-MB entry & AE verification pending', unit: 'MR', who: 'NS / STP/JE/SAE',
        n: rep ? m.cnt('emb') + m.cnt('verify') : null, age: rep ? oldestTo(m.mrRows, ['emb', 'verify']) : null,
        sub: rep ? m.cnt('emb') + ' e-MB entry · ' + m.cnt('verify') + ' AE verification · PBA skips this' : 'Needs the MR-wise report (R4.2 + R4.4)' },
      { g: 'gp', key: 'fill', label: 'MR fill pending', title: 'MR fill pending', unit: 'MR', who: 'V.L.E',
        n: rep ? m.cnt('fill_today') + m.cnt('fill_pending') : pp.mode === 'other' ? null : iay.fill_due || 0,
        age: rep ? oldestTo(m.mrRows, ['fill_today', 'fill_pending']) : null,
        sub: rep ? 'Period ended, not filled' + (m.cnt('fill_today') ? ' · ' + m.cnt('fill_today') + ' end today' : '') : 'PBA only (IAY Tracker)' + o.iayWhen },
      { g: 'gp', key: 'gen', label: 'Wage list generation pending', title: 'Wage list generation pending', unit: 'MR', who: 'V.L.E',
        n: genMr, amt: o.wlAmt || null, age: rep ? oldestTo(m.mrRows, ['wl_pending']) : null,
        sub: 'Filled, no wage list' + (o.wlPay ? ' · ' + nf(o.wlPay) + ' MR amount from Payment only' : '') + (o.wlNoAmt ? ' · ' + nf(o.wlNoAmt) + ' MR no amount (Payment only not done)' : '') + (m.gen.at ? ' · Generate Wagelist page: ' + m.gen.items.length + ' works' + (o.held.length ? ', ' + o.held.length + ' held for accounts' : '') : '') + ' · K-Desk → Generate WL' },
      { g: 'gp', key: 'send', label: 'Send pending wage list', title: 'Send pending wage list', unit: 'WL', who: 'V.L.E',
        n: m.send.at ? m.send.items.length : null, amt: o.sendKnown ? o.sendAmt : null,
        age: daysSince(m.send.items.reduce(function (t, x) { return x.date && (!t || x.date < t) ? x.date : t; }, null)),
        sub: m.send.at ? 'On the Send Wagelist page' + (m.hold.sendHeld.length ? ' · ' + m.hold.sendHeld.length + ' on hold (no ABPS)' : '') + ' · K-Desk → Send WL' : 'K-Desk has not read the Send Wagelist page yet' },
      { g: 'gp', key: 'hold', label: 'On hold', title: 'On hold (no ABPS)', unit: 'WL', who: 'BANK/NPCI (ABPS)',
        n: pp.mode === 'other' || m.hold.missing ? null : m.hold.held.length,
        sub: pp.mode === 'other' ? 'Only PBA wage lists are held' : m.hold.missing ? 'Run SQL v245' : 'K-Desk will not send these' + (m.hold.people.length ? ' · ' + m.hold.people.length + ' people need ABPS' : '') },
      { g: 'oth', key: 'sign1', label: '1st signature', title: '1st signature', unit: 'FTO', who: 'Secy/Secy-in Charge', needPay: true,
        n: b ? b.s1_pend : P.sign.s1.n, amt: P.sign.s1.amt || null, age: P.sign.s1.age,
        sub: (s1w.length ? s1w.length + ' wage lists inside' : 'FTO made, not signed') },
      { g: 'oth', key: 'sign2', label: '2nd signature', title: '2nd signature', unit: 'FTO', who: 'E.A./E.A. in Charge', needPay: true,
        n: b ? b.s2_pend : P.sign.s2.n, amt: P.sign.s2.amt || null, age: P.sign.s2.age,
        sub: (s2w.length ? s2w.length + ' wage lists inside' : '1st sign done') },
      { g: 'oth', key: 'bank', label: 'Bank credit', title: 'Bank credit', unit: 'workers', who: 'Bank / PFMS', needPay: true,
        n: P.paid.length || b ? (bankN || (b ? b.pend_txn : 0)) : null,
        sub: 'Both signatures done, not credited yet' + (bankWl ? ' · ' + bankWl + ' WL' : '') + (oth.length ? ' · ' + oth.length + ' WL other' : '') },
      { g: 'ret', key: 'rej', label: 'Rejected', title: 'Rejected by bank', unit: 'workers', who: 'GP', needPay: true,
        n: P.paid.length || b ? (rejN || (b ? b.r_rej : 0)) : null, amt: rejAmt || null,
        sub: 'Fix the account and send again · K-Desk → Payment Diagnostic' },
      { g: 'done', key: 'done', label: 'Paid', title: 'Paid this FY', unit: 'workers', who: '', route: true, noRow: true,
        n: b ? (b.done_txn || 0) + (b.part_txn_ok || 0) : null,
        sub: b ? (P.week != null ? nf(P.week) + ' in the last 7 days' : '') : '' }
    ];
    rows.forEach(function (r) { if (r.needPay && !P.has && !P.blk && !P.paid.length) r.off = true; });
    return { rows: rows, running: rep ? m.cnt('running') : null };
  }
  var RGROUPS = [['run', 'Not due yet'], ['gp', 'With the GP · your work'], ['oth', 'Sent · with block, signatories, bank'], ['end', 'Back to GP · paid']];
  function drawRoute(box, R) {
    box.innerHTML = '';
    var stops = [{ key: 'running', label: 'Running MR', unit: 'MR', n: R.running, g: 'run' }].concat(R.rows.filter(function (r) { return r.route !== false && !(r.key === 'hold' && r.n == null); }));
    var big = {};
    ['gp', 'oth'].forEach(function (g) { var top = null; stops.forEach(function (s) { if (s.g === g && s.n && (!top || s.n > top.n)) top = s; }); if (top) big[top.key] = 1; });
    var wrap = el('div', null, 'pr-groups'), cols = [];
    RGROUPS.forEach(function (G) {
      var list = stops.filter(function (s) { return G[0] === 'end' ? s.g === 'ret' || s.g === 'done' : s.g === G[0]; });
      if (!list.length) return;
      cols.push((G[0] === 'run' ? 1.4 : list.length) + 'fr');
      var gb = el('div', null, 'pr-grp g-' + G[0]);
      var tot = G[0] === 'gp' ? list.filter(function (s) { return s.n; }).length : null;
      var hd = el('div', null, 'pr-gh'); hd.appendChild(el('span', G[1]));
      if (tot != null) hd.appendChild(el('small', tot ? tot + ' to do' : 'all clear'));
      gb.appendChild(hd);
      var tr = el('div', null, 'pr-track'); tr.style.gridTemplateColumns = 'repeat(' + list.length + ',1fr)';
      list.forEach(function (s) {
        var st = el('div', null, 'pr-st g-' + s.g + (big[s.key] ? ' big' : '') + (s.n === 0 && s.g !== 'done' ? ' clear' : '') + (s.n == null ? ' none' : '') + (s.key === 'hold' && s.n ? ' warn' : ''));
        st.appendChild(el('i', null, 'pr-dot'));
        st.appendChild(el('span', s.label, 'pr-l'));
        var v = el('b', nf(s.n), 'pr-v'); if (s.n != null) v.appendChild(el('small', s.n === 1 ? String(s.unit).replace(/s$/, '') : s.unit, 'pr-u'));
        st.appendChild(v);
        if (s.key !== 'running' && s.key !== 'done' && s.n) {
          st.classList.add('go'); st.title = 'Show the list';
          st.addEventListener('click', function () { pp.open = s.key; render(); var r = document.getElementById('pr-row-' + s.key); if (r) r.scrollIntoView({ behavior: 'smooth', block: 'center' }); });
        }
        tr.appendChild(st);
      });
      gb.appendChild(tr); wrap.appendChild(gb);
    });
    wrap.style.gridTemplateColumns = cols.join(' ');
    box.appendChild(wrap);
  }
  var GROUPS = { gp: ['With the GP', 'do these in order'], oth: ['Sent, with others', 'follow up only'], ret: ['Back to the GP', 'fix and send again'] };
  function drawRegister(box, R, m) {
    box.innerHTML = '';
    var t = el('table', null, 'pr-reg'), hd = el('tr');
    [['#', 'no'], ['Stage', ''], ['Waiting', 'num'], ['Amount', 'num m-hide'], ['With', 'm-hide'], ['Oldest', 'm-hide'], ['', '']].forEach(function (h) { hd.appendChild(el('th', h[0], h[1])); });
    t.appendChild(hd);
    var gi = 0, last = '';
    R.rows.forEach(function (r) {
      if (r.noRow) return;
      if (r.key === 'hold' && !r.n) return;
      if (r.g !== last) { last = r.g; var g = el('tr', null, 'pr-grp'), gtd = el('td'); gtd.colSpan = 7; gtd.appendChild(el('b', GROUPS[r.g][0])); gtd.appendChild(document.createTextNode(GROUPS[r.g][1])); g.appendChild(gtd); t.appendChild(g); }
      gi++;
      var tr = el('tr', null, (r.n === 0 ? 'clear' : '') + (r.off || r.n == null ? ' off' : '') + (pp.open === r.key ? ' open' : '')); tr.id = 'pr-row-' + r.key;
      tr.appendChild(el('td', r.key === 'hold' ? '⏸' : String(gi), 'no'));
      var st = el('td', null, 'stage'); st.appendChild(document.createTextNode(r.title)); st.appendChild(el('small', r.off ? 'Needs the FTO data from the Raspberry Pi' : r.sub)); tr.appendChild(st);
      var nt = el('td', nf(r.n), 'num'); if (r.n != null) nt.appendChild(el('span', r.n === 1 ? r.unit.replace(/s$/, '') : r.unit, 'q')); tr.appendChild(nt);
      tr.appendChild(el('td', r.amt ? money(r.amt) : '—', 'num m-hide'));
      tr.appendChild(el('td', r.who, 'with m-hide'));
      var at = el('td', null, 'm-hide'); var a = r.n ? r.age : null;
      at.appendChild(el('span', a == null ? '—' : a + ' d', 'age ' + (a == null ? 'n' : a > 30 ? 'r' : a > 7 ? 'y' : 'g'))); tr.appendChild(at);
      var ac = el('td', null, 'act');
      var can = r.n && !r.off;
      if (can) { var bt = el('button', pp.open === r.key ? 'Hide' : 'View', 'btn-light btn-small'); bt.type = 'button'; ac.appendChild(bt); }
      tr.appendChild(ac);
      if (can) tr.addEventListener('click', function () { pp.open = pp.open === r.key ? '' : r.key; render(); });
      t.appendChild(tr);
      if (can && pp.open === r.key) { var dr = el('tr', null, 'pr-det'), dtd = el('td'); dtd.colSpan = 7; dtd.appendChild(detail(r.key, m)); dr.appendChild(dtd); t.appendChild(dr); }
    });
    var wrap = el('div', null, 'pr-regwrap'); wrap.appendChild(t); box.appendChild(wrap);
    var done = R.rows.filter(function (r) { return r.key === 'done'; })[0];
    if (done && done.n != null) box.appendChild(el('div', 'Paid this FY: ' + nf(done.n) + ' workers (FTO processed by the bank)' + (done.sub ? ' · ' + done.sub : ''), 'pr-note'));
    if (R.running != null) box.appendChild(el('div', 'Not due yet: ' + nf(R.running) + ' running MR (period not ended). They come into step 1 or 2 when the period ends.', 'pr-note'));
  }
  function signTable(box, m, st) {
    var L = m.pay.sign[st].list; if (!L.length) return;
    var h = el('div', 'FTOs waiting for this signature', 'muted'); h.style.margin = '10px 0 4px'; h.style.fontWeight = '600'; box.appendChild(h);
    box.appendChild(table(['FTO', 'FTO date', 'Days', 'Workers', 'Amount'], L.sort(function (a, b) { return (b.days || 0) - (a.days || 0); }).map(function (x) {
      return [el('span', x.fto, 'pp-code'), x.date || '—', x.days == null ? '—' : String(x.days), String(x.txn), money(x.amt)];
    })));
  }
  // new keys reuse the old wait / paid views, filtered
  var SUBKEY = { bank: ['paid', 'pend'], rej: ['paid', 'rej'] };
  function subModel(key, m) {
    var k = SUBKEY[key]; if (!k) return null;
    var pay = Object.assign({}, m.pay);
    if (k[0] === 'wait') pay.wait = m.pay.wait.filter(function (x) { return x.st === k[1] || (k[1] === 'sign2' && x.st === 'other'); });
    else pay.paid = m.pay.paid.filter(function (x) { return k[1] === 'pend' ? x.n_pend > 0 : x.n_rej > 0; });
    return { key: k[0], m: Object.assign({}, m, { pay: pay }) };
  }

  function table(head, rows) {
    var wrap = el('div', null, 'table-wrap'); wrap.style.maxHeight = '320px'; wrap.style.background = '#fff';
    var t = el('table'), th = el('thead'), tr = el('tr'), tb = el('tbody');
    head.forEach(function (h) { tr.appendChild(el('th', h)); }); th.appendChild(tr); t.appendChild(th);
    rows.forEach(function (r) { var x = el('tr'); r.forEach(function (c) { var td = el('td'); if (c instanceof Node) td.appendChild(c); else td.textContent = c; x.appendChild(td); }); tb.appendChild(x); });
    t.appendChild(tb); wrap.appendChild(t); return wrap;
  }
  function tag(text, cls) { return el('span', text, 'pp-tag ' + (cls || '')); }

  /* ---------------------- Excel download (2026-11-21, Koushik: every step downloadable) ---------------------- */
  var XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = XLSX_URL; s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('Could not load the Excel library. Check the internet.')); }; document.head.appendChild(s);
    });
  }
  var STAGE_TXT = { running: 'Running', emb: 'e-MB pending', verify: 'AE verify pending', fill_pending: 'MR fill pending', fill_today: 'MR fill pending (ends today)', wl_pending: 'Filled · WL pending' };
  function num(v) { return v == null || v === '' ? '' : Number(v); }
  function mrSheet(m, keys) {
    return [['Work code', 'Work', 'PBA', 'MR', 'MR from', 'MR to', 'Stage', 'Amount (e-MB)', 'Persondays (Payment only)', 'Amount (Payment only)']].concat(m.mrRows.filter(function (x) { return keys.indexOf(x.s) >= 0; }).map(function (x) {
      return [x.code, x.name || '', isPba(x.code) ? 'PBA' : '', x.mr, x.from || '', x.to || '', STAGE_TXT[x.s] || x.s, num(x.tot), Number(x.pd) > 0 ? Number(x.pd) : '', Number(x.amt) > 0 ? Number(x.amt) : ''];
    }));
  }
  // one step → [{ name, rows }] (plain values, all rows, full codes)
  function stepSheets(key, m) {
    var sm = subModel(key, m); if (sm) return stepSheets(sm.key, sm.m);
    if (key === 'sign1' || key === 'sign2') return m.pay.sign[key === 'sign1' ? 's1' : 's2'].list.length ? [{ name: key === 'sign1' ? '1st sign pending' : '2nd sign pending', rows: [['FTO', 'FTO date', 'Days', 'Workers', 'Amount']].concat(m.pay.sign[key === 'sign1' ? 's1' : 's2'].list.map(function (x) {
      return [x.fto, x.date || '', x.days == null ? '' : x.days, x.txn, num(x.amt)];
    })) }] : [];
    if (key === 'emb') return m.rep ? [{ name: 'e-MB AE verify', rows: mrSheet(m, ['emb', 'verify']) }] : [];
    if (key === 'fill') return m.rep ? [{ name: 'MR fill pending', rows: mrSheet(m, ['fill_today', 'fill_pending']) }] : [];
    if (key === 'gen') {
      var out = [{ name: 'WL not generated', rows: [['Work code', 'Work', 'Held back (A/c)']].concat(m.gen.items.map(function (x) { return [x.code, x.name || '', x.held > 0 ? x.held : '']; })) }];
      if (m.rep) out.push({ name: 'Filled MRs WL pending', rows: mrSheet(m, ['wl_pending']) });
      var bm = blockedMap(), acc = [['Work code', 'Tried on', 'Job card', 'Applicant', 'Name', 'Account status']];
      var open = {}; (m.mrRows || []).forEach(function (x) { if (x.s === 'wl_pending') open[String(x.code).toUpperCase()] = 1; });
      Object.keys(open).forEach(function (c) { var b = bm[c]; if (!b) return;
        ((b.people || []).length ? b.people : [{}]).forEach(function (x) { acc.push([c, fmtDay(b.at), x.jc || '', x.ap || '', x.name || '', x.jc ? personText(x) : 'Held for account']); });
      });
      if (acc.length > 1) out.push({ name: 'Tried - account', rows: acc });
      return out;
    }
    if (key === 'send') return [{ name: 'Send pending', rows: [['Wage list', 'FY', 'Work code', 'PBA', 'Amount', 'Amount from', 'Hold']].concat(m.send.items.map(function (x) {
      return [x.wl, x.scope || '', x.code || '', x.pba ? 'PBA' : '', num(x.amt), x.amtFrom === 'wlc' ? 'WL Caste' : x.amtFrom === 'wlv' ? 'K-Desk View Wagelist' : x.amt != null ? 'K-Desk' : '', x.hold ? 'Hold · ' + (REASON[x.hold.reason] || 'manual')[0] : ''];
    })) }];
    if (key === 'hold') return m.hold.all.length ? [{ name: 'Hold no ABPS', rows: [['Wage list', 'On Hold', 'Beneficiary', 'Job card', 'Work code', 'Village', 'Reason', 'Portal check', 'Checked at', 'No ABPS', 'On Send page', 'Admin choice', 'Note', 'By', 'When']].concat(m.hold.all.map(function (x) {
      return [x.wl, x.held ? 'Yes' : 'Released', x.ben || '', x.jcn || '', x.code || '', x.village || '', x.reason ? REASON[x.reason][0] : 'Held by admin', VERDICT[x.verdict] ? VERDICT[x.verdict][0] : '',
              x.checked_at ? new Date(x.checked_at).toLocaleString('en-GB') : '', noNames(x),
              x.in_send == null ? '' : x.in_send ? 'Yes' : 'No', x.manual || '', x.note || '', x.by || '', x.at ? new Date(x.at).toLocaleString('en-GB') : ''];
    })) }, { name: 'ABPS pending people', rows: [['Name', 'Job card', 'Village', 'Wage lists on Hold', 'Amount', 'Checked on portal', 'Informed', 'Note', 'By', 'When']].concat(m.hold.people.map(function (p) {
      return [p.name, p.jc, p.village || '', p.wls.join(', '), p.amt || '', p.checked ? 'Yes' : 'Not yet', p.note.informed ? 'Yes' : 'No', p.note.note || '', p.note.by || '', p.note.at ? new Date(p.note.at).toLocaleString('en-GB') : ''];
    })) }] : [];
    if (key === 'wait') return [{ name: 'Sent waiting FTO', rows: [['Wage list', 'Work code', 'PBA', 'MRs', 'Waiting at', 'FTO', 'Days', 'Amount']].concat(m.pay.wait.map(function (x) {
      return [x.wl, x.code || '', x.pba ? 'PBA' : '', x.mrs, (WAIT_TXT[x.st] || WAIT_TXT.other)[0], x.fto || '', x.days || '', num(x.amt)];
    })) }];
    if (key === 'paid') return [{ name: 'Paid Rejected', rows: [['Wage list', 'FTO', 'Workers', 'Paid', 'Paid amount', 'Rejected', 'Rejected amount', 'Signed, not credited', 'Not credited amount', 'Last date']].concat(m.pay.paid.map(function (x) {
      return [x.wl, x.fto || '', x.n, x.n_ok, x.amt_ok, x.n_rej, x.amt_rej, x.n_pend, x.amt_pend, x.last || ''];
    })) }];
    if (key === 'sent') return [{ name: 'Sent 7 days', rows: [['Wage list', 'Work code', 'Amount', 'Sent at']].concat(m.sent.map(function (x) {
      return [x.wl, x.code || '', num(x.amt), x.sent_at ? new Date(x.sent_at).toLocaleString('en-GB') : x.mt ? 'Sent (Muster Track), WL date ' + x.wl_date : ''];
    })) }];
    return [];
  }
  function gpLabel() { var o = $('ppGp').selectedOptions && $('ppGp').selectedOptions[0]; return (o ? o.textContent : 'GP').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, ''); }
  function saveSheets(sheets, what) {
    if (!sheets.length) { status('Nothing to download here.', 'info'); return; }
    loadXlsx().then(function () {
      var wb = XLSX.utils.book_new();
      sheets.forEach(function (sh) {
        var ws = XLSX.utils.aoa_to_sheet(sh.rows);
        ws['!cols'] = sh.rows[0].map(function (h, i) { return { wch: Math.min(60, Math.max(String(h).length + 2, i === 1 ? 40 : 12)) }; });
        XLSX.utils.book_append_sheet(wb, ws, sh.name.slice(0, 31));
      });
      var mode = pp.mode === 'pba' ? '_PBA' : pp.mode === 'other' ? '_Other' : '';
      XLSX.writeFile(wb, 'Pipeline_' + what + '_' + gpLabel() + mode + '_' + new Date().toISOString().slice(0, 10) + '.xlsx');
    }).catch(function (e) { status(e.message || String(e), 'error'); });
  }
  function dlButton(onClick) {
    var b = el('button', '⭳ Excel', 'btn-light btn-small'); b.type = 'button'; b.style.margin = '0 0 6px';
    b.addEventListener('click', function (e) { e.stopPropagation(); onClick(); }); return b;
  }
  function downloadAll() {
    if (!pp.data) { status('Pick a GP first.', 'info'); return; }
    var m = model(), sheets = [];
    ['emb', 'fill', 'gen', 'send', 'hold', 'sign1', 'sign2', 'sent', 'paid'].forEach(function (k) { sheets = sheets.concat(stepSheets(k, m)); });
    saveSheets(sheets, 'All');
  }

  // v259 (2026-12-14, Koushik): non-PBA MRs come to the portal's "MR Filling – Payment only" page already
  // filled from the NS's e-MB (MB No, Page No, attendance, amount). Send them as one K-Desk Payment only job:
  // K-Desk opens each MR, checks the page's own values and presses Save; a page that is not filled is skipped.
  function kdeskFillBox(box, m) {
    var rows = ((m.rep && m.rep.rows) || []).filter(function (x) { return !isPba(x.code) && (x.s === 'fill_pending' || x.s === 'fill_today'); });
    if (!rows.length) return;
    var today = rows.filter(function (x) { return x.s === 'fill_today'; }).length, works = {}, oldest = null;
    rows.forEach(function (x) { works[String(x.code).toUpperCase()] = 1; if (x.to && (!oldest || x.to < oldest)) oldest = x.to; });
    var bar = el('div', null, 'pp-kd'); bar.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 10px';
    bar.appendChild(el('div', 'Non-PBA: ' + nf(rows.length) + ' MR · ' + nf(Object.keys(works).length) + ' works. The portal page is already filled from the e-MB; K-Desk only checks and presses Save.', 'muted'));
    var go = el('button', 'Send to K-Desk (Payment only)', 'btn-primary btn-small'); go.type = 'button';
    bar.appendChild(go); box.appendChild(bar);
    var card = el('div', null, 'pp-kd-card hidden');
    card.style.cssText = 'border:1px solid var(--gs-line);border-radius:10px;padding:12px 14px;margin:0 0 12px';
    box.appendChild(card);
    go.addEventListener('click', function () {
      card.textContent = ''; card.classList.remove('hidden'); go.disabled = true;
      card.appendChild(el('b', 'Send ' + nf(rows.length) + ' MRs to K-Desk?'));
      [['GP', gpNameFor(pp.gp) || String(pp.gp)], ['Muster rolls', nf(rows.length) + ' MR · ' + nf(Object.keys(works).length) + ' works'],
       ['Oldest ended', oldest ? fmtDay(oldest) : '—'], ['K-Desk will', 'Open each MR, check the page, press Save']].forEach(function (a) {
        var r = el('div'); r.style.cssText = 'display:flex;gap:10px;margin-top:4px'; var k = el('span', a[0], 'muted'); k.style.minWidth = '110px';
        r.appendChild(k); r.appendChild(el('span', a[1])); card.appendChild(r);
      });
      var pickWrap = el('div'); pickWrap.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px';
      var plab = el('span', 'How many MRs', 'muted'); plab.style.minWidth = '110px';
      pickWrap.appendChild(plab);
      var selLimit = 200, lbtns = [];
      [[100, '100'], [200, '200'], [300, '300'], [null, 'All']].forEach(function (o) {
        var b = el('button', o[1], o[0] === 200 ? 'btn-primary btn-small' : 'btn-light btn-small');
        b.type = 'button';
        b.addEventListener('click', function () {
          selLimit = o[0];
          lbtns.forEach(function (x) { x.btn.className = x.val === selLimit ? 'btn-primary btn-small' : 'btn-light btn-small'; });
        });
        lbtns.push({ val: o[0], btn: b });
        pickWrap.appendChild(b);
      });
      card.appendChild(pickWrap);
      var lab = el('label'); lab.style.cssText = 'display:flex;gap:6px;align-items:center;margin-top:8px';
      var cb = document.createElement('input'); cb.type = 'checkbox'; cb.disabled = !today;
      lab.appendChild(cb); lab.appendChild(el('span', 'Leave out MRs ending today' + (today ? ' (' + today + ')' : ''))); card.appendChild(lab);
      var note = el('div', 'Only MRs whose e-MB is done. Oldest MRs are sent first. MRs already in an open K-Desk job, or already saved by K-Desk, are left out. K-Desk types nothing; if a page is not filled it skips that MR.', 'muted');
      note.style.marginTop = '8px'; card.appendChild(note);
      var act = el('div'); act.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px';
      var no = el('button', 'Cancel', 'btn-light btn-small'), yes = el('button', 'Send job', 'btn-primary btn-small'); no.type = yes.type = 'button';
      act.appendChild(no); act.appendChild(yes); card.appendChild(act);
      no.addEventListener('click', function () { card.classList.add('hidden'); go.disabled = false; });
      yes.addEventListener('click', function () {
        yes.disabled = no.disabled = true; loading('Sending job to K-Desk...');
        SB.rpc('admin_mr_fill_job', { p_gp_id: pp.gp, p_skip_today: !!cb.checked, p_limit: selLimit }).then(function (r) {
          loading(''); card.classList.add('hidden'); go.disabled = false; r = r || {};
          var left = [r.busy ? nf(r.busy) + ' already in an open K-Desk job' : '', r.saved ? nf(r.saved) + ' already saved by K-Desk' : ''].filter(Boolean).join(', ');
          var rem = r.remaining != null ? ' ' + nf(r.remaining) + ' remaining.' : '';
          if (!r.job_id) status('No job made: nothing new to send' + (left ? ' (' + left + ').' : '.'), 'info');
          else status('Job #' + r.job_id + ' sent: ' + nf(r.total) + ' MRs.' + rem + ' In K-Desk open Payment only → Admin job.' + (left ? ' Left out: ' + left + '.' : ''), 'ok');
        }, function (e) {
          loading(''); yes.disabled = no.disabled = false;
          status(/admin_mr_fill_job|PGRST202/.test(((e && e.code) || '') + ' ' + ((e && e.message) || '')) ? 'Run SQL v298 first (supabase/2027-01-02_nonpba_mr_fill_batch_v298.sql).' : errText(e), 'err');
        });
      });
    });
  }

  /* ---------------------- Wage List pending: period → work (one job = one work + one period) ---------------------- */
  var wlPick = {};   // ticked jobs, kept while the page is open (key has the GP, so GPs do not mix)
  function wlGroups(rows) {
    var by = {};
    rows.forEach(function (x) {
      var to = String(x.to || '').slice(0, 10), from = String(x.from || '').slice(0, 10) || to, k = from + '|' + to;
      var g = by[k] || (by[k] = { from: from, to: to, label: mrPeriod(x), jobs: {}, list: [] });
      var j = g.jobs[x.code];
      if (!j) { j = g.jobs[x.code] = { code: x.code, name: x.name || '', mrs: [], amt: 0, noAmt: 0, kd: 0 }; g.list.push(j); }
      j.mrs.push(x.mr); j.amt += mrAmt(x); if (!mrAmt(x)) j.noAmt++; if (x.kd) j.kd++;
    });
    var out = Object.keys(by).sort().map(function (k) { return by[k]; });
    return out;
  }
  // v274: what Gram Setu knows about the last try of a work
  function blockedMap() { var m = {}; (((pp.data || {}).blocked) || []).forEach(function (b) { m[String(b.code).toUpperCase()] = b; }); return m; }
  function blockedState(b) {
    if (!b) return 'new';
    var p = b.people || [];
    return p.length && p.every(function (x) { return x.updated; }) ? 'retry' : 'blocked';
  }
  function blockedText(b) {
    var p = b.people || [], u = p.filter(function (x) { return x.updated; }).length, d = fmtDay(b.at);
    if (blockedState(b) === 'retry') return '✅ A/c updated · try again';
    return '⚠ ' + d + ' · A/c held' + (p.length ? ' · ' + p.length + (p.length > 1 ? ' people' : ' person') + (u ? ' (' + u + ' updated)' : '') : '');
  }
  function personText(x) {
    return x.updated ? 'Account updated' : x.noac ? (x.has ? 'A/C in Gram Setu, not on portal' : 'No A/C') : 'A/C problem' + (x.ac4 ? ' · …' + x.ac4 : '');
  }
  // v275: K-Desk's answer for a work + period (Admin jobs); 'sent' = job made, no answer yet
  function resultMap() { var m = {}; ((((pp.data || {}).kdres) || {}).works || []).forEach(function (x) { m[String(x.code).toUpperCase() + '|' + x.from + '|' + x.to] = x; }); return m; }
  function workState(b, r) {
    if (r && r.result === 'generated' && !(b && new Date(b.at) > new Date(r.at))) return 'done';
    if (r && r.result === 'sent') return 'sent';
    if (b) return blockedState(b);
    if (!r) return 'new';
    return r.result === 'held' ? 'blocked' : 'check';
  }
  function resultTag(state, r) {
    if (!r) return null;
    if (state === 'done') { var n = /WL0*(\d+)$/.exec(r.wl); return tag('✅ Done' + (r.wl ? ' · WL ' + (n ? n[1] : r.wl) : ''), 't3'); }
    if (state === 'sent') return tag('⏳ Sent to K-Desk · no result yet', 't1');
    if (state === 'check') return tag(r.result === 'check' ? '❓ Not sure · check on portal' : r.result === 'skipped' ? '↷ Not in the portal list' : '✗ Failed', r.result === 'skipped' ? 't1' : 'bad');
    return null;
  }
  function jobsBox() {
    var list = (((pp.data || {}).kdres) || {}).jobs || [];
    if (!list.length) return null;
    var box = el('details', null, 'wlp-b wlp-jobs'); box.appendChild(el('summary', 'K-Desk job summary (last 3 days)'));
    var words = [['generated', '✅ Done '], ['held', '⚠ Held '], ['check', '❓ Not sure '], ['skipped', '↷ Not in list '], ['error', '✗ Error '], ['message', '✗ Failed ']];
    list.forEach(function (j) {
      var n = j.n || {}, got = words.filter(function (w) { return n[w[0]]; }).map(function (w) { return w[1] + nf(n[w[0]]); });
      var done = words.reduce(function (t, w) { return t + (n[w[0]] || 0); }, 0);
      if (done < j.total) got.push((j.open ? '⏳ No result yet ' : 'Left ') + nf(j.total - done));
      var at = new Date(j.at), line = el('div');
      line.appendChild(el('span', '#' + j.id + ' · ' + fmtDay(j.at) + ' ' + at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) + ' · ' + nf(j.total) + ' work · ' + got.join(' · ')));
      box.appendChild(line);
    });
    return box;
  }
  // 'todo' = everything K-Desk has not made yet; the cards group the work states by what to do next
  var wlShow = 'todo', wlKind = 'all', wlQ = '';
  var WL_CARDS = [['ready', '🟢 Ready to send', ['new', 'retry']], ['account', '🔴 Fix account', ['blocked']],
    ['look', '🟡 Check result / portal', ['check', 'sent']], ['done', '✅ Done', ['done']]];
  var WL_SUB = { new: 'Not tried', retry: 'Ready to retry', check: 'Failed / check', sent: 'No result yet' };
  function wlInView(st, view) {
    if (view === 'all') return true;
    if (view === 'todo') return st !== 'done';
    var c = WL_CARDS.filter(function (x) { return x[0] === view; })[0];
    return c ? c[2].indexOf(st) >= 0 : st === view;
  }
  function wlInKind(code) { return wlKind === 'all' || (wlKind === 'iay') === !!isPba(code); }
  // PBA beneficiary names (IAY Tracker, the same read the IAY tab uses) — loaded once per GP, filled in when they arrive
  var benBy = {};
  function benNames(g) {
    var pre = prefixFor(g); if (!pre) return Promise.resolve({});
    return benBy[pre] || (benBy[pre] = SB.rpc('iay_works_full', { p_jc_prefix: pre }, { retry: true, timeout: 90000 }).then(function (rows) {
      var m = {}; (rows || []).forEach(function (x) { if (x.name) m[String(x.wc).toUpperCase()] = x.name; }); return m;
    }, function () { delete benBy[pre]; return {}; }));
  }
  // v276: one note per working period, shown in the period's heading even when it is closed
  var NOTE_QUICK = ['PBA', 'Non-PBA', '1st page', '2nd page', '3rd page'];
  function periodNote(det, head, g) {
    if (!g.from || !g.to) return;
    var gpId = pp.gp;
    noteBox(det, head, { list: (pp.data || {}).wlNotes, label: g.label, mine: function (n) { return n.from === g.from && n.to === g.to; },
      make: function (t) { return { from: g.from, to: g.to, note: t }; },
      put: function (t) { return SB.rpc('admin_wl_note_save', { p_gp_id: gpId, p_from: g.from, p_to: g.to, p_note: t }); } });
  }
  function noteBox(det, head, o) {
    var list = o.list, mine = o.mine;
    if (!list) return;
    var btn = el('button', '', 'btn-light btn-small wlp-nbtn'), view = el('div', null, 'wlp-note'); btn.type = 'button';
    var box = el('div', null, 'wlp-edit'), area = el('textarea'), quick = el('div', null, 'wlp-sum'), save = el('button', 'Save', 'btn-primary btn-small'), cancel = el('button', 'Cancel', 'btn-light btn-small');
    save.type = cancel.type = 'button'; area.rows = 3; area.maxLength = 500; area.placeholder = 'Note'; area.setAttribute('aria-label', 'Note for ' + o.label);
    function text() { var n = list.filter(mine)[0]; return n ? n.note : ''; }
    function draw() {
      var t = text(); view.textContent = t ? '📝 ' + t : ''; view.style.display = t ? '' : 'none';
      btn.textContent = t ? '📝 Edit' : '📝 Note';
    }
    function close() { box.style.display = 'none'; }
    btn.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      if (box.style.display === 'none') { det.open = true; area.value = text(); box.style.display = ''; area.focus(); } else close();
    });
    NOTE_QUICK.forEach(function (w) {
      var b = el('button', '+ ' + w, 'btn-light btn-small'); b.type = 'button'; quick.appendChild(b);
      b.addEventListener('click', function () { var v = area.value.trim(); area.value = (v ? v + ' · ' : '') + w; area.focus(); });
    });
    cancel.addEventListener('click', close);
    save.addEventListener('click', function () {
      save.disabled = true;
      o.put(area.value).then(function (r) {
        save.disabled = false;
        for (var i = list.length - 1; i >= 0; i--) if (mine(list[i])) list.splice(i, 1);
        if (r && r.note) list.push(o.make(r.note));
        close(); draw(); status(r && r.note ? 'Note saved.' : 'Note removed.', 'ok');
      }, function (e) { save.disabled = false; status(errText(e), 'err'); });
    });
    var acts = el('div', null, 'wlp-sum'); acts.appendChild(save); acts.appendChild(cancel);
    box.appendChild(area); box.appendChild(quick); box.appendChild(acts); close(); draw();
    head.appendChild(btn); head.appendChild(view); det.appendChild(box);
  }
  // v277: wage lists waiting to be sent — cards by what to do, grouped by the day the list was made, oldest first
  var sdShow = 'all', sdKind = 'all', sdQ = '', sdView = 'wl';
  var sdPick = {};   // v278: ticked wage lists (key has the GP)
  var SD_OLD = 7;   // days
  function sendList(m) {
    var wrap = el('div', null, 'wlp'), gpId = pp.gp, notes = (pp.data || {}).sendNotes;
    var rows = m.send.items.map(function (x) {
      var day = String(x.date || '').slice(0, 10), age = day ? daysSince(day) : null;
      return { x: x, day: day, age: age, pba: !!x.pba || isPba(x.code),
               txt: [x.wl, shortWl(x.wl), x.code, x.name].join(' ').toLowerCase() };
    });
    var cards = [['ready', '🟢 Ready to send', function (r) { return !r.x.hold; }],
                 ['old', '⏰ Waiting ' + SD_OLD + '+ days', function (r) { return !r.x.hold && r.age != null && r.age >= SD_OLD; }],
                 ['hold', '⏸ On hold (no ABPS)', function (r) { return !!r.x.hold; }]];
    function inKind(r) { return sdKind === 'all' || (sdKind === 'iay') === r.pba; }
    function shown(r) {
      var c = cards.filter(function (c) { return c[0] === sdShow; })[0];
      var q = sdQ.trim().toLowerCase();
      return inKind(r) && (!c || c[2](r)) && (!q || r.txt.indexOf(q) >= 0);
    }
    var viewBar = el('div', null, 'wlp-sum'), cardBox = el('div', null, 'wlp-cards wlp-cards3'), tools = el('div', null, 'wlp-sum'), sumLine = el('div', null, 'wlp-sum'), listBox = el('div');
    var find = el('input'); find.type = 'search'; find.className = 'wlp-q'; find.placeholder = 'Search wage list no, work code or name'; find.value = sdQ; find.setAttribute('aria-label', 'Search wage lists');
    find.addEventListener('input', function () { sdQ = find.value; paint(); });
    tools.appendChild(find);
    var kinds = [['all', 'All schemes'], ['iay', 'IAY'], ['other', 'Other']].map(function (k) {
      var b = el('button', k[1]); b.type = 'button'; tools.appendChild(b);
      b.addEventListener('click', function () { sdKind = k[0]; paint(); });
      return { k: k[0], b: b };
    });
    // two ways to look: one list by wage list number (with its generate date), or grouped by that date
    var views = [['wl', 'Wage list wise'], ['date', 'Date wise']].map(function (v) {
      var b = el('button', v[1]); b.type = 'button'; viewBar.appendChild(b);
      b.addEventListener('click', function () { sdView = v[0]; paint(); });
      return { k: v[0], b: b };
    });
    // v278: tick wage lists and send them to K-Desk (only those on the portal list, not on Hold, not already in a job)
    function sj() { return (pp.data || {}).sendJobs; }
    function up(w) { return String(w).toUpperCase(); }
    function key(r) { return gpId + '|' + up(r.x.wl); }
    var inJob = {}, result = {};
    function readJobs() {
      var d = sj() || {};
      inJob = {}; (d.jobs || []).forEach(function (j) { (j.wls || []).forEach(function (w) { inJob[up(w)] = j.id; }); });
      result = d.results || {};
    }
    function canTick(r) { return !!sj() && !r.x.hold && !inJob[up(r.x.wl)]; }
    // sent, or the portal may have it already: left out of Select all (tick by hand if needed)
    function sentByKdesk(r) { return ['sent', 'check', 'not listed'].indexOf((result[up(r.x.wl)] || {}).result) >= 0; }
    var bar = el('div', null, 'wlp-sum'), barText = el('b'), jobsLine = el('div');
    var every = el('button', 'Select all', 'btn-light btn-small'), send = el('button', '📤 Send to K-Desk', 'btn-primary btn-small'), clear = el('button', 'Clear', 'btn-light btn-small');
    every.type = send.type = clear.type = 'button';
    bar.appendChild(barText); bar.appendChild(every); bar.appendChild(send); bar.appendChild(clear);
    var boxes = [], heads = [];   // what is on screen, to keep the ticks in step
    function ticked() { return rows.filter(function (r) { return sdPick[key(r)] && canTick(r); }); }
    function refresh() {
      var t = ticked(), n = t.length, hid = t.filter(function (r) { return !shown(r); }).length;
      barText.textContent = n ? nf(n) + ' ticked' + (total(t) ? ' · ' + money(total(t)) : '') + (hid ? ' · ' + nf(hid) + ' hidden by search' : '') : 'No wage list ticked';
      send.disabled = clear.disabled = !n;
      every.disabled = !rows.some(function (r) { return shown(r) && canTick(r) && !sentByKdesk(r) && !sdPick[key(r)]; });
      boxes.forEach(function (b) { b.box.checked = !!sdPick[key(b.r)]; });
      heads.forEach(function (h) {
        var l = h.list.filter(function (r) { return canTick(r) && !sentByKdesk(r); }), on = h.list.filter(function (r) { return canTick(r) && sdPick[key(r)]; }).length;
        h.box.disabled = !l.length && !on; h.box.checked = on > 0 && on >= l.length; h.box.indeterminate = on > 0 && on < l.length;
      });
    }
    every.addEventListener('click', function () {
      var n = ticked().length;
      rows.filter(function (r) { return shown(r) && canTick(r) && !sentByKdesk(r); }).forEach(function (r) { if (!sdPick[key(r)] && n < 300) { sdPick[key(r)] = 1; n++; } });
      refresh();
    });
    clear.addEventListener('click', function () { rows.forEach(function (r) { delete sdPick[key(r)]; }); refresh(); });
    function reloadJobs() {
      return SB.rpc('admin_send_jobs', { p_gp_id: gpId }).then(function (x) { if (pp.gp === gpId && pp.data) { pp.data.sendJobs = x; paint(); } }, function () {});
    }
    send.addEventListener('click', function () {
      var t = ticked(); if (!t.length) return;
      if (t.length > 300) { status('At most 300 wage lists in one job. Tick fewer.', 'err'); return; }
      if (!window.confirm('Send ' + t.length + ' wage list(s)' + (total(t) ? ' · ' + money(total(t)) : '') + ' to K-Desk? K-Desk will send them for payment when you start the job there.')) return;
      send.disabled = true; loading('Sending job to K-Desk...');
      SB.rpc('admin_send_job', { p_gp_id: gpId, p_wls: t.map(function (r) { return r.x.wl; }) }).then(function (o) {
        loading(''); o = o || {};
        var left = [o.busy ? nf(o.busy) + ' already in an open job' : '', o.gone ? nf(o.gone) + ' no longer on the portal list' : ''].filter(Boolean).join(', ');
        if (!o.job_id) { status('No job made' + (left ? ' (' + left + ')' : '') + '.', 'info'); }
        else {
          t.forEach(function (r) { delete sdPick[key(r)]; });
          status('Job #' + o.job_id + ' sent: ' + nf(o.total) + ' wage lists. In K-Desk open Send Wagelist For Payment → Admin job.' + (left ? ' Left out: ' + left + '.' : ''), 'ok');
        }
        return reloadJobs();
      }, function (e) { loading(''); refresh(); status(errText(e), 'err'); });
    });
    function drawJobs() {
      jobsLine.textContent = '';
      ((sj() || {}).jobs || []).forEach(function (j) {
        var line = el('div', null, 'wlp-sum'), x = el('button', 'Cancel job', 'btn-light btn-small'); x.type = 'button';
        line.appendChild(el('span', '📤 Job #' + j.id + ' is waiting in K-Desk · ' + nf(j.total) + ' WL', 'muted')); line.appendChild(x);
        x.addEventListener('click', function () {
          if (!window.confirm('Cancel job #' + j.id + '? If K-Desk is already running it, press Stop there too.')) return;
          SB.rpc('admin_send_job_cancel', { p_gp_id: gpId, p_id: j.id }).then(reloadJobs, function (e) { status(errText(e), 'err'); });
        });
        jobsLine.appendChild(line);
      });
    }
    function row(r, withDate) {
      var x = r.x, tick = canTick(r), line = el(tick ? 'label' : 'div', null, 'wlp-s'), info = el('span');
      if (tick) {
        var box = el('input'); box.type = 'checkbox'; box.setAttribute('aria-label', 'Tick ' + shortWl(x.wl)); box.checked = !!sdPick[key(r)];
        box.addEventListener('change', function () { if (box.checked) sdPick[key(r)] = 1; else delete sdPick[key(r)]; refresh(); });
        line.appendChild(box); boxes.push({ box: box, r: r });
      }
      info.appendChild(el('b', shortWl(x.wl)));
      if (withDate) info.appendChild(el('small', r.day ? 'Generated ' + fmtDay(r.day) + (r.age > 0 ? ' · ' + nf(r.age) + (r.age === 1 ? ' day ago' : ' days ago') : ' · today') : 'Generate date not known', 'muted'));
      if (x.code) info.appendChild(el('span', shortCode(x.code), 'pp-code'));
      if (x.name) info.appendChild(el('small', x.name, 'muted'));
      var right = el('span');
      right.appendChild(el('b', x.amt != null ? money(x.amt) + (x.amtFrom === 'wlc' ? ' ⚖' : '') : '—'));
      if (r.pba) right.appendChild(tag('PBA', 't1'));
      if (x.hold) right.appendChild(tag('⏸ Hold', 'bad'));
      var res = result[up(x.wl)];
      if (inJob[up(x.wl)]) right.appendChild(tag('📤 Job #' + inJob[up(x.wl)], 't1'));
      else if (res && res.result === 'sent') right.appendChild(tag('✓ Sent by K-Desk', 't3'));
      else if (res && res.result === 'not listed') right.appendChild(tag('↷ Not in portal list', 't1'));
      else if (res && res.result === 'check') right.appendChild(tag('❓ Check portal', 't1'));
      else if (res && res.result !== 'hold') { var bad = tag('✗ Not sent', 'bad'); if (res.msg) { bad.title = res.msg; info.appendChild(el('small', res.msg, 'muted')); } right.appendChild(bad); }
      line.appendChild(info); line.appendChild(right);
      return line;
    }
    var open = {};   // groups the user opened stay open across filtering
    function total(list) { return list.reduce(function (n, r) { return n + (Number(r.x.amt) || 0); }, 0); }
    function paint() {
      cardBox.textContent = ''; listBox.textContent = ''; boxes = []; heads = [];
      readJobs(); drawJobs(); bar.style.display = sj() ? '' : 'none';
      cards.forEach(function (c) {
        var l = rows.filter(function (r) { return inKind(r) && c[2](r); }), on = sdShow === c[0];
        var b = el('button', null, 'wlp-card' + (on ? ' on' : '')); b.type = 'button'; b.setAttribute('aria-pressed', on ? 'true' : 'false');
        b.appendChild(el('span', c[1])); b.appendChild(el('b', nf(l.length))); b.appendChild(el('small', total(l) ? money(total(l)) : '—'));
        b.addEventListener('click', function () { sdShow = on ? 'all' : c[0]; paint(); });
        cardBox.appendChild(b);
      });
      kinds.forEach(function (k) { k.b.className = 'btn-small ' + (sdKind === k.k ? 'btn-primary' : 'btn-light'); });
      var vis = rows.filter(shown), by = {};
      sumLine.textContent = '';
      sumLine.appendChild(el('b', nf(vis.length) + ' wage list' + (vis.length === 1 ? '' : 's') + (total(vis) ? ' · ' + money(total(vis)) : '')));
      vis.forEach(function (r) { (by[r.day] = by[r.day] || []).push(r); });
      views.forEach(function (v) { v.b.className = 'btn-small ' + (sdView === v.k ? 'btn-primary' : 'btn-light'); });
      if (sdView === 'wl') {
        if (!vis.length) listBox.appendChild(el('div', 'No wage list here.', 'muted'));
        else {
          var flat = el('div', null, 'wlp-g wlp-flat');
          vis.slice().sort(function (a, b) { return String(a.x.wl).localeCompare(String(b.x.wl)); }).forEach(function (r) { flat.appendChild(row(r, true)); });
          listBox.appendChild(flat);
        }
        refresh();
        return;
      }
      var days = Object.keys(by).sort(function (a, b) { return (a || '9') < (b || '9') ? -1 : 1; });
      if (!days.length) listBox.appendChild(el('div', 'No wage list here.', 'muted'));
      days.forEach(function (day, i) {
        var l = by[day], det = el('details', null, 'wlp-g'), head = el('summary'), body = el('div', null, 'wlp-b'), age = l[0].age;
        if (sj()) {   // tick a whole day
          var all = el('input'); all.type = 'checkbox'; all.setAttribute('aria-label', 'Tick all wage lists of ' + (day ? fmtDay(day) : 'unknown date'));
          all.addEventListener('click', function (e) {
            e.stopPropagation();
            l.forEach(function (r) { if (!all.checked) delete sdPick[key(r)]; else if (canTick(r) && !sentByKdesk(r)) sdPick[key(r)] = 1; });
            refresh();
          });
          head.appendChild(all); heads.push({ box: all, list: l });
        }
        head.appendChild(el('b', day ? fmtDay(day) : 'Date not known'));
        head.appendChild(el('span', nf(l.length) + ' WL' + (total(l) ? ' · ' + money(total(l)) : '') + (age != null ? ' · ' + (age > 0 ? nf(age) + (age === 1 ? ' day ago' : ' days ago') : 'today') : ''), 'muted'));
        det.appendChild(head);
        if (notes && day) noteBox(det, head, { list: notes, label: fmtDay(day), mine: function (n) { return n.date === day; },
          make: function (t) { return { date: day, note: t }; },
          put: function (t) { return SB.rpc('admin_wl_date_note_save', { p_gp_id: gpId, p_date: day, p_note: t }); } });
        var filled = false;
        function fill() {   // rows are built only when the day is opened
          if (filled || !det.open) return; filled = true;
          l.forEach(function (r) { body.appendChild(row(r)); });
          refresh();
        }
        det.addEventListener('toggle', function () { open[day] = det.open; fill(); });
        det.appendChild(body);
        det.open = open[day] != null ? open[day] : (i === 0 || !!sdQ.trim());
        fill();
        listBox.appendChild(det);
      });
      refresh();
    }
    wrap.appendChild(cardBox); wrap.appendChild(tools); wrap.appendChild(viewBar); wrap.appendChild(sumLine); wrap.appendChild(jobsLine); wrap.appendChild(bar); wrap.appendChild(listBox);
    paint();
    return wrap;
  }
  function wlPeriodList(rows) {
    var wrap = el('div', null, 'wlp'), groups = wlGroups(rows), gpKey = gp() || 0;
    var sum0 = el('div', null, 'wlp-sum'), sumText = el('b'), clear = el('button', 'Clear', 'btn-light btn-small'); clear.type = 'button';
    var send = el('button', '📤 Send to K-Desk', 'btn-primary btn-small'); send.type = 'button';
    var every = el('button', 'Select all', 'btn-light btn-small'); every.type = 'button';
    sum0.appendChild(sumText); sum0.appendChild(every); sum0.appendChild(send); sum0.appendChild(clear); wrap.appendChild(sum0);
    var periodsOf = {};   // v273: a work with two pending periods can be sent (separate jobs), with a warning
    groups.forEach(function (g) { g.list.forEach(function (j) { periodsOf[j.code] = (periodsOf[j.code] || 0) + 1; }); });
    function twoPeriods(code) { return periodsOf[code] > 1; }
    send.addEventListener('click', function () {
      var items = all.filter(function (a) { return wlPick[a.key]; }).map(function (a) { return { code: a.job.code, from: a.group.from, to: a.group.to }; });
      var made = all.filter(function (a) { return wlPick[a.key] && a.state === 'done'; }).length;
      var warn = (made ? '\n\n⚠ ' + made + ' ticked work(s): K-Desk already made the wage list.' : '') + (items.some(function (x) { return twoPeriods(x.code); }) ? '\n\n⚠ Some ticked works have MRs pending in more than one period. After the first wage list, check on the portal that it has only that period\'s MRs.' : '');
      if (!items.length || !window.confirm('Send ' + items.length + ' work(s) to K-Desk? K-Desk will make real wage lists when you start the job.' + warn)) return;
      if (items.length > 200) { status('At most 200 works in one job. Tick fewer.', 'err'); return; }
      send.disabled = true; loading('Sending job to K-Desk...');
      SB.rpc('admin_wl_job', { p_gp_id: pp.gp, p_items: items }).then(function (r) {
        loading(''); send.disabled = false; r = r || {};
        var left = [r.busy ? nf(r.busy) + ' already in an open job' : '', r.gone ? nf(r.gone) + ' no longer pending' : '', r.multi ? nf(r.multi) + ' with two periods' : ''].filter(Boolean).join(', ');
        if (!r.job_id) { status('No job made' + (left ? ' (' + left + ')' : '') + '.', 'info'); return; }
        all.forEach(function (a) { delete wlPick[a.key]; }); refresh();
        var two = r.jobs > 1 ? ' Made ' + nf(r.jobs) + ' jobs (one work, one period in each): when a job finishes, press Admin job again.' : '';
        status('Job #' + r.job_id + ' sent: ' + nf(r.total) + ' works. In K-Desk open Generate Wagelist → Admin job.' + two + (left ? ' Left out: ' + left + '.' : ''), 'ok');
      }, function (e) {
        loading(''); send.disabled = false;
        status(/admin_wl_job|PGRST202/.test(((e && e.code) || '') + ' ' + ((e && e.message) || '')) ? 'Run SQL v272 first (supabase/2026-12-23_kdesk_wl_jobs_v272.sql).' : errText(e), 'err');
      });
    });
    var all = [], names = [], bm = blockedMap(), rm = resultMap();
    function resOf(g, j) { return rm[String(j.code).toUpperCase() + '|' + g.from + '|' + g.to]; }
    function stateOf(g, j) { return workState(bm[String(j.code).toUpperCase()], resOf(g, j)); }
    var txt = {};   // what the search box looks in, per work + period
    function key(g, j) { return gpKey + '|' + g.from + '|' + g.to + '|' + j.code; }
    function shown(g, j) { return wlInKind(j.code) && wlInView(stateOf(g, j), wlShow); }
    function found(g, j) { var q = wlQ.trim().toLowerCase(); return !q || (txt[key(g, j)] || '').indexOf(q) >= 0; }
    // v275: Select all and the period tick leave out works K-Desk already made (tick one by hand if needed)
    function pickable(g, j) { return shown(g, j) && found(g, j) && (wlShow === 'done' || stateOf(g, j) !== 'done'); }
    var cards = el('div', null, 'wlp-cards'), tools = el('div', null, 'wlp-sum'), subs = el('div', null, 'wlp-sum');
    var none = el('div', 'No works here.', 'muted');
    var find = el('input'); find.type = 'search'; find.className = 'wlp-q'; find.placeholder = 'Search name, work code, MR or job card'; find.value = wlQ; find.setAttribute('aria-label', 'Search works');
    find.addEventListener('input', function () { wlQ = find.value; paint(); });
    tools.appendChild(find);
    var kinds = [['all', 'All schemes'], ['iay', 'IAY'], ['other', 'Other']].map(function (k) {
      var x = el('button', k[1]); x.type = 'button'; tools.appendChild(x);
      x.addEventListener('click', function () { wlKind = k[0]; applyShow(); });
      return { k: k[0], b: x };
    });
    function chip(text, view) {
      var x = el('button', text, 'btn-small ' + (wlShow === view ? 'btn-primary' : 'btn-light')); x.type = 'button'; subs.appendChild(x);
      x.addEventListener('click', function () { wlShow = view; applyShow(); });
    }
    function drawCards() {
      cards.textContent = ''; subs.textContent = '';
      WL_CARDS.forEach(function (c) {
        var n = 0, amt = 0;
        groups.forEach(function (g) { g.list.forEach(function (j) { if (wlInKind(j.code) && c[2].indexOf(stateOf(g, j)) >= 0) { n++; amt += j.amt; } }); });
        var on = wlShow === c[0] || c[2].indexOf(wlShow) >= 0;
        var x = el('button', null, 'wlp-card' + (on ? ' on' : '')); x.type = 'button'; x.setAttribute('aria-pressed', on ? 'true' : 'false');
        x.appendChild(el('span', c[1])); x.appendChild(el('b', nf(n))); x.appendChild(el('small', amt ? money(amt) : '—'));
        x.addEventListener('click', function () { wlShow = on ? 'todo' : c[0]; applyShow(); });
        cards.appendChild(x);
        if (on && c[2].length > 1) { chip('All in this card', c[0]); c[2].forEach(function (st) { chip(WL_SUB[st], st); }); }
      });
      chip('All pending', 'todo'); chip('All incl. done', 'all');
      kinds.forEach(function (k) { k.b.className = 'btn-small ' + (wlKind === k.k ? 'btn-primary' : 'btn-light'); });
    }
    // Account card: the same held works seen person by person — each person once, the most blocking first
    var folk = el('div', null, 'wlp-folk'), folkOpen = true;
    function people() {
      var codes = {}, who = {}, noName = 0, done = 0;
      groups.forEach(function (g) { g.list.forEach(function (j) { if (wlInKind(j.code) && stateOf(g, j) === 'blocked') codes[String(j.code).toUpperCase()] = j.name; }); });
      Object.keys(codes).forEach(function (c) {
        var list = (bm[c] || {}).people || [], left = list.filter(function (x) { return !x.updated; });
        if (!list.length) noName++;
        done += list.length - left.length;
        left.forEach(function (x) {
          var k = String(x.jc).toUpperCase() + '#' + (x.ap || x.name), p = who[k] || (who[k] = { x: x, works: [] });
          p.works.push(c);
        });
      });
      var rows = Object.keys(who).map(function (k) { return who[k]; }).sort(function (a, b) { return b.works.length - a.works.length || String(a.x.name).localeCompare(String(b.x.name)); });
      var held = {}; rows.forEach(function (p) { p.works.forEach(function (c) { held[c] = 1; }); });
      return { rows: rows, works: Object.keys(held).length, noName: noName, done: done, names: codes };
    }
    function drawPeople() {
      folk.textContent = '';
      folk.style.display = wlShow === 'blocked' || wlShow === 'account' ? '' : 'none';
      if (folk.style.display) return;
      var d = people(), q = wlQ.trim().toLowerCase();
      var det = el('details', null, 'wlp-g'); det.open = folkOpen; det.addEventListener('toggle', function () { folkOpen = det.open; });
      var sum = el('summary'); sum.appendChild(el('b', 'By person'));
      sum.appendChild(el('span', d.rows.length ? 'Fix ' + nf(d.rows.length) + (d.rows.length > 1 ? ' accounts' : ' account') + ' to free ' + nf(d.works) + (d.works > 1 ? ' works' : ' work') : 'No names known', 'muted'));
      det.appendChild(sum);
      var body = el('div', null, 'wlp-b');
      if (d.rows.length) body.appendChild(dlButton(function () {
        var all = people(), sh = [['Name', 'Job card', 'Applicant', 'Problem', 'Works held', 'Work codes']];
        all.rows.forEach(function (p) { sh.push([p.x.name || '', p.x.jc, p.x.ap || '', personText(p.x), p.works.length, p.works.join(', ')]); });
        saveSheets([{ name: 'Account to fix', rows: sh }], 'Account_to_fix');
      }));
      d.rows.filter(function (p) { return !q || (p.x.name + ' ' + p.x.jc + ' ' + p.works.join(' ')).toLowerCase().indexOf(q) >= 0; }).forEach(function (p) {
        var line = el('div'), info = el('span'); info.appendChild(el('b', p.x.name || '—')); info.appendChild(el('small', ' ' + p.x.jc + (p.x.ap ? ' #' + p.x.ap : ''), 'muted'));
        info.title = p.works.map(function (c) { return shortCode(c) + ' ' + d.names[c]; }).join('\n');
        line.appendChild(info);
        var marks = el('span'); marks.appendChild(tag(personText(p.x), 'bad')); marks.appendChild(tag(nf(p.works.length) + (p.works.length > 1 ? ' works held' : ' work held'), 't1')); line.appendChild(marks);
        body.appendChild(line);
      });
      var note = [d.done ? nf(d.done) + ' already updated, so not listed' : '', d.noName ? nf(d.noName) + ' work(s) with no account name' : ''].filter(Boolean).join(' · ');
      if (note) body.appendChild(el('small', note, 'muted'));
      det.appendChild(body); folk.appendChild(det);
    }
    // search only hides rows (ticks stay); a card or scheme change also unticks what it hides
    function paint() {
      var any = false;
      all.forEach(function (a) { var v = shown(a.group, a.job) && found(a.group, a.job); a.wrap.style.display = v ? '' : 'none'; if (v) any = true; });
      groups.forEach(function (g) {
        var vis = g.list.filter(function (j) { return shown(g, j) && found(g, j); });
        g.det.style.display = vis.length ? '' : 'none';
        g.sum.textContent = nf(vis.length) + (vis.length > 1 ? ' works' : ' work') + ' · ' + nf(vis.reduce(function (n, j) { return n + j.mrs.length; }, 0)) + ' MR';
        if (wlQ.trim() && vis.length) g.det.open = true;
      });
      none.style.display = any ? 'none' : '';
      drawPeople();
      refresh();
    }
    function applyShow() {
      all.forEach(function (a) { if (!shown(a.group, a.job)) delete wlPick[a.key]; });
      drawCards(); paint();
    }
    wrap.appendChild(cards); wrap.appendChild(tools); wrap.appendChild(subs);
    var jb = jobsBox(); if (jb) wrap.appendChild(jb);
    wrap.appendChild(folk);
    wrap.appendChild(sum0); wrap.appendChild(none);   // Select all / Send sit right above the list
    function refresh() {
      var n = 0, mr = 0, amt = 0, per = {};
      all.forEach(function (a) {
        a.box.checked = !!wlPick[a.key];
        if (wlPick[a.key]) { n++; mr += a.job.mrs.length; amt += a.job.amt; per[a.group.from + '|' + a.group.to] = 1; }
      });
      groups.forEach(function (g) {
        var vis = g.list.filter(function (j) { return pickable(g, j) || (shown(g, j) && wlPick[key(g, j)]); }), on = vis.filter(function (j) { return wlPick[key(g, j)]; }).length;
        g.head.checked = on > 0 && on === vis.length; g.head.indeterminate = on > 0 && on < vis.length;
      });
      var hid = all.filter(function (a) { return wlPick[a.key] && a.wrap.style.display === 'none'; }).length;
      sumText.textContent = n ? nf(n) + (n > 1 ? ' jobs' : ' job') + ' ticked · ' + nf(Object.keys(per).length) + (Object.keys(per).length > 1 ? ' periods' : ' period') + ' · ' + nf(mr) + ' MR' + (amt ? ' · ' + money(amt) : '') : 'No work ticked';
      if (hid) sumText.textContent += ' · ' + nf(hid) + ' ticked but hidden by search';
      clear.disabled = send.disabled = !n;
      every.disabled = n >= 200 || !all.some(function (a) { return !wlPick[a.key] && pickable(a.group, a.job); });
    }
    groups.forEach(function (g, gi) {
      var det = el('details', null, 'wlp-g'), head = el('summary'); g.det = det;
      det.open = gi === 0 || g.list.some(function (j) { return wlPick[key(g, j)]; });
      g.head = el('input'); g.head.type = 'checkbox'; g.head.setAttribute('aria-label', 'Tick all works of ' + g.label);
      g.head.addEventListener('click', function (e) {
        e.stopPropagation();
        g.list.forEach(function (j) { if (g.head.checked) { if (pickable(g, j)) wlPick[key(g, j)] = 1; } else if (shown(g, j)) delete wlPick[key(g, j)]; });
        refresh();
      });
      head.appendChild(g.head); head.appendChild(el('b', g.label));
      g.sum = el('span', '', 'muted'); head.appendChild(g.sum);
      det.appendChild(head);
      periodNote(det, head, g);
      g.list.forEach(function (j) {
        var row = el('label', null, 'wlp-j'), box = el('input'), k = key(g, j); box.type = 'checkbox';
        box.addEventListener('change', function () { if (box.checked) wlPick[k] = 1; else delete wlPick[k]; refresh(); });
        // one line per work: who · code · MR · marks — amount at the right
        var mid = el('span', null, 'wlp-w'), b = bm[String(j.code).toUpperCase()];
        var reg = isPba(j.code) && /REG\.?\s*NO\.?\s*([A-Z]{2}\d+)/i.exec(j.name);
        var who1 = el('b', reg ? reg[1] : j.name, 'wlp-n'); who1.title = j.name; mid.appendChild(who1);
        txt[k] = [j.code, j.name, j.mrs.join(' '), ((bm[String(j.code).toUpperCase()] || {}).people || []).map(function (p) { return p.name + ' ' + p.jc; }).join(' ')].join(' ').toLowerCase();
        if (isPba(j.code)) names.push({ el: who1, k: k, code: String(j.code).toUpperCase(), reg: reg ? reg[1] : '' });
        mid.appendChild(el('span', shortCode(j.code), 'pp-code'));
        mid.appendChild(el('small', 'MR ' + j.mrs.join(', '), 'muted'));
        var r = resOf(g, j), st = stateOf(g, j), rt = resultTag(st, r);
        if (st === 'done' || st === 'sent') b = null;   // the newer K-Desk answer replaces the old account mark
        if (rt) { if (r.msg) rt.title = r.msg; mid.appendChild(rt); }
        if (b) mid.appendChild(tag(blockedText(b), blockedState(b) === 'retry' ? 't3' : 'bad'));
        else if (!rt && r && st === 'blocked') mid.appendChild(tag('⚠ A/c held', 'bad'));
        if (j.noAmt && isPba(j.code)) mid.appendChild(tag('Payment only pending' + (j.noAmt > 1 ? ' ' + j.noAmt + ' MR' : ''), 'bad'));
        if (j.kd) mid.appendChild(tag(j.kd + ' MR saved by K-Desk', 't3'));
        if (twoPeriods(j.code)) mid.appendChild(tag('⚠ ' + periodsOf[j.code] + ' periods', 't1'));
        var end = el('span', null, 'wlp-a');
        end.appendChild(el('b', j.amt ? money(j.amt) : '—'));
        row.appendChild(box); row.appendChild(mid); row.appendChild(end);
        var item = el('div'); item.appendChild(row);
        if (b && (b.people || []).length) {
          var who = el('details', null, 'wlp-b'); who.appendChild(el('summary', 'Show accounts'));
          b.people.forEach(function (x) { var line = el('div'); line.appendChild(el('span', (x.name || '—') + ' · ' + x.jc + (x.ap ? ' #' + x.ap : ''))); line.appendChild(tag(personText(x), x.updated ? 't3' : 'bad')); who.appendChild(line); });
          item.appendChild(who);
        }
        det.appendChild(item);
        all.push({ key: k, box: box, job: j, group: g, wrap: item, state: st });
      });
      wrap.appendChild(det);
    });
    clear.addEventListener('click', function () { all.forEach(function (a) { delete wlPick[a.key]; }); refresh(); });
    every.addEventListener('click', function () {   // one job takes at most 200 works: oldest periods first
      var n = all.filter(function (a) { return wlPick[a.key]; }).length, vis = all.filter(function (a) { return pickable(a.group, a.job); });
      vis.forEach(function (a) { if (!wlPick[a.key] && n < 200) { wlPick[a.key] = 1; n++; } });
      refresh();
      if (vis.length > 200) status('Ticked 200 of ' + nf(vis.length) + ' works (oldest first). Send these, then tick the rest.', 'info');
    });
    applyShow();
    if (names.length) benNames(pp.gp).then(function (m) {
      names.forEach(function (n) { if (!m[n.code]) return; n.el.textContent = m[n.code]; n.el.title = n.reg ? 'REG ' + n.reg : ''; txt[n.k] += ' ' + String(m[n.code]).toLowerCase(); });
      if (wlQ.trim()) paint();
    });
    return wrap;
  }

  function detail(key, m) {
    var sm = subModel(key, m);
    if (sm) return detail(sm.key, sm.m);
    var box = el('div', null, 'pp-detail');
    if (stepSheets(key, m).length) box.appendChild(dlButton(function () { saveSheets(stepSheets(key, model()), key); }));
    if (key === 'sign1' || key === 'sign2') {
      var sk = key === 'sign1' ? 's1' : 's2';
      if (!m.pay.sign[sk].list.length) box.appendChild(el('div', 'The FTO list is not available; only the count from the FTO Status report.', 'muted'));
      signTable(box, m, sk); return box;
    }
    var STXT = { fill_today: ['Ends today', 'bad'], fill_pending: ['Not filled', 'bad'], emb: ['e-MB pending', 't1'], verify: ['AE verify pending', 't2'], wl_pending: ['WL pending', 't3'] };
    function mrTable(keys) {
      var rows = m.mrRows.filter(function (x) { return keys.indexOf(x.s) >= 0; });
      if (!rows.length) { box.appendChild(el('div', 'Nothing here.', 'muted')); return box; }
      box.appendChild(table(['Work code', 'Work', 'MR', 'MR period', 'Stage', 'Amount'], rows.slice(0, 800).map(function (x) {
        var a = mrAmt(x);
        return [el('span', shortCode(x.code), 'pp-code'), x.name || '', x.mr, mrPeriod(x), (x.kd ? tag("Saved by K-Desk", "t3") : tag(STXT[x.s][0], STXT[x.s][1])),
          a ? money(a) + (!(Number(x.tot) > 0) && Number(x.pd) > 0 ? ' · ' + nf(x.pd) + ' days' : '') : isPba(x.code) && x.s === 'wl_pending' && !x.kd ? 'Payment only not done' : '—'];
      })));
      if (rows.length > 800) box.appendChild(el('div', 'First 800 of ' + rows.length + ' MRs.', 'muted'));
      return box;
    }
    if (key === 'fill' && m.rep) { if (pp.mode !== 'pba') kdeskFillBox(box, m); return mrTable(['fill_today', 'fill_pending']); }   // MR fill only; filled MRs (WL pending) are under Wage List
    if (key === 'emb') return mrTable(['emb', 'verify']);
    if (key === 'fill') {
      box.appendChild(el('div', 'The IAY tab has the MR-wise list (which MR, which beneficiary, fill date).', 'muted'));
      var b = el('button', '🏠 Open IAY tab', 'btn-light btn-small'); b.style.marginTop = '6px';
      b.addEventListener('click', function () { var t = document.querySelector('.tab[data-tab="iay"]'); if (t) t.click(); });
      box.appendChild(b); return box;
    }
    if (key === 'gen') {
      if (m.rep) {   // one list only: the period-wise list (MR-wise report) replaces the flat work list above
        box.appendChild(el('div', 'PBA MRs have no e-MB amount. The amount here is what K-Desk Payment only saved on the MR (sent to Gram Setu when it saves).', 'muted'));
        var wlp = m.mrRows.filter(function (x) { return x.s === 'wl_pending'; });
        box.appendChild(wlp.length ? wlPeriodList(wlp) : el('div', m.gen.at ? 'No work is waiting for a wage list.' : 'Open Generate Wagelist on the portal with K-Desk once.', 'muted'));
        return box;
      }
      if (!m.gen.items.length) box.appendChild(el('div', m.gen.at ? 'No work is waiting for a wage list.' : 'Open Generate Wagelist on the portal with K-Desk once.', 'muted'));
      else box.appendChild(table(['Work code', 'Work', 'Note'], m.gen.items.map(function (x) {
        return [el('span', shortCode(x.code), 'pp-code'), x.name || '', x.held > 0 ? tag(x.held + ' held back · A/c', 'bad') : tag('WL pending', 't2')];
      })));
      return box;
    }
    if (key === 'send') {
      if (!m.send.items.length) { box.appendChild(el('div', m.send.at ? 'No wage list is waiting to be sent.' : 'Open Send Wagelist For Payment on the portal with K-Desk once.', 'muted')); return box; }
      box.appendChild(sendList(m));
      if (m.send.items.some(function (x) { return x.amtFrom === 'wlc'; })) box.appendChild(el('div', '⚖ = amount taken from the WL Caste report of that wage list.', 'muted'));
      return box;
    }
    if (key === 'hold') return holdDetail(box, m);
    if (key === 'wait') {
      if (!m.pay.wait.length) { box.appendChild(el('div', 'No sent wage list is waiting.', 'muted')); return box; }
      box.appendChild(table(['Wage list', 'Work code', 'MRs', 'Waiting at', 'FTO', 'Days', 'Amount'], m.pay.wait.map(function (x) {
        var t = WAIT_TXT[x.st] || WAIT_TXT.other;
        return [shortWl(x.wl), x.code ? el('span', shortCode(x.code), 'pp-code') : '—', String(x.mrs), tag(t[0], t[1]), x.fto || '—', String(x.days || ''), x.amt != null ? money(x.amt) : '—'];
      })));
      box.appendChild(el('div', 'From the portal\'s Muster Track: these wage lists are already sent (not on the Send Wagelist page). "FTO not made yet" = portal says "Pending for signature of 1st Signatory" with no FTO number; days = how long the portal says it is waiting.', 'muted'));
      return box;
    }
    if (key === 'paid') {
      box.appendChild(table(['Wage list', 'FTO', 'Workers', 'Paid', 'Rejected', 'Signed, not credited', 'Last'], m.pay.paid.map(function (x) {
        return [shortWl(x.wl), x.fto || '', String(x.n), x.n_ok + ' · ' + money(x.amt_ok), x.n_rej ? tag(x.n_rej + ' · ' + money(x.amt_rej), 'bad') : '—',
                x.n_pend ? tag(x.n_pend + ' · ' + money(x.amt_pend), 't1') : '—', x.last || ''];
      })));
      box.appendChild(el('div', '"Signed, not credited" = FTO 1st + 2nd sign done, bank has not credited the account yet. Worker names: Report → 💳 Payment → FTO.', 'muted'));
      return box;
    }
    if (key === 'sent') {
      if (!m.sent.length) { box.appendChild(el('div', 'Nothing sent in the last 7 days.', 'muted')); return box; }
      box.appendChild(table(['Wage list', 'Work code', 'Amount', 'Sent'], m.sent.map(function (x) {
        return [shortWl(x.wl), x.code ? el('span', shortCode(x.code), 'pp-code') : '—', x.amt != null ? money(x.amt) : '—', x.sent_at ? fmtAt(x.sent_at) : 'WL ' + fmtDay(x.wl_date) + ' · portal'];
      })));
    }
    return box;
  }

  /* ---------------------- ⏸ Hold (v245) ---------------------- */
  var REASON = {
    // who worked = the IAY Tracker names ("BENEFICIARY (+co-worker)"); family members who did not work are not looked at
    none: ['Worker has no ABPS (none in family)', 'bad'], main: ['Beneficiary (worker) has no ABPS', 'bad'], plus: ['Co-worker on this WL has no ABPS', 'bad'],
    check: ['Check: worker name not matched', 't1'], no_worker: ['Job card not in Gram Setu', 't1']
  };
  var VERDICT = { unverified: ['Not checked on portal', 'dim'], ok: ['Checked: all have ABPS', 't4'], hold: ['Checked: no ABPS in WL', 'bad'] };
  function noNames(x) { return (x.no_people || []).map(function (p) { return p.name; }).filter(Boolean).join(', ') || x.names || ''; }
  // same key as admin_wl_hold_person_set: JOB CARD|NAME (letters only)
  function personKey(jc, name) { return String(jc || '').toUpperCase().replace(/[^A-Z0-9\/-]/g, '') + '|' + String(name || '').toUpperCase().replace(/[^A-Z]/g, ''); }
  // people without ABPS in the wage lists on Hold, one row per person
  function holdPeople(held, notes) {
    var by = {}, out = [];
    held.forEach(function (x) {
      (x.no_people || []).forEach(function (p) {
        var k = personKey(p.jc || x.jcn, p.name); if (!/\|[A-Z]+$/.test(k) || /^\|/.test(k)) return;
        var r = by[k]; if (!r) { r = by[k] = { key: k, name: p.name, jc: p.jc || x.jcn, village: x.village || '', wls: [], amt: 0, checked: false, note: notes[k] || {} }; out.push(r); }
        if (r.wls.indexOf(x.wl) < 0) r.wls.push(x.wl);
        var a = Number(String(p.amt || '').replace(/[^0-9.]/g, '')); if (a) r.amt += a;
        if (x.verdict === 'hold') r.checked = true;
      });
    });
    return out.sort(function (a, b) { return (a.note.informed ? 1 : 0) - (b.note.informed ? 1 : 0) || String(a.village).localeCompare(String(b.village)) || a.jc.localeCompare(b.jc); });
  }
  function personSet(p, informed, note) {
    loading('Saving...');
    return SB.rpc('admin_wl_hold_person_set', { p_gp_id: pp.gp, p_key: p.key, p_informed: informed, p_note: note || null }).then(function () {
      loading(''); status(p.name + (informed ? ': marked as told.' : ': not told yet.'), 'ok');
      return reloadHolds();
    }, function (e) { loading(''); status(errText(e), 'err'); });
  }
  function peopleView(box, h) {
    var note = el('div', 'People without ABPS in the wage lists on Hold. Tell them to do NPCI mapping at the bank. When the ABPS Sync shows ABPS, their wage lists are released by themselves.', 'muted');
    note.style.margin = '6px 0'; box.appendChild(note);
    if (!h.people.length) { box.appendChild(el('div', 'Nobody. No wage list is on Hold for missing ABPS.', 'muted')); return box; }
    box.appendChild(table(['Name', 'Job card', 'Village', 'Wage lists', 'Amount', 'Told', 'Note'], h.people.slice(0, 800).map(function (p) {
      var cb = el('input'); cb.type = 'checkbox'; cb.checked = !!p.note.informed; cb.title = 'Tick when this person has been told';
      cb.addEventListener('click', function (e) { e.stopPropagation(); });
      cb.addEventListener('change', function () { personSet(p, cb.checked, p.note.note); });
      var nb = el('button', p.note.note ? '✎ ' + p.note.note : '✎ Add note', 'btn-light btn-small'); nb.type = 'button'; nb.style.whiteSpace = 'nowrap';
      nb.addEventListener('click', function (e) {
        e.stopPropagation(); var t = window.prompt('Note for ' + p.name, p.note.note || ''); if (t === null) return; personSet(p, !!p.note.informed, t);
      });
      var nm = el('div'); nm.appendChild(el('div', p.name || '—'));
      if (!p.checked) nm.appendChild(el('div', 'from IAY Tracker, not checked on portal', 'pp-code'));
      if (p.note.informed && p.note.at) nm.appendChild(el('div', 'Told · ' + (p.note.by || 'admin') + ' · ' + fmtAt(p.note.at), 'pp-code'));
      return [nm, el('span', p.jc || '—', 'pp-code'), p.village || '—', p.wls.map(shortWl).join(', '), p.amt ? '₹' + p.amt.toLocaleString('en-IN') : '—', cb, nb];
    })));
    if (h.people.length > 800) box.appendChild(el('div', 'First 800 of ' + h.people.length + '. Excel has all.', 'muted'));
    return box;
  }
  function holdSet(wl, action, note) {
    loading('Saving...');
    return SB.rpc('admin_wl_hold_set', { p_gp_id: pp.gp, p_wl: wl, p_action: action, p_note: note || null }).then(function () {
      loading(''); status(shortWl(wl) + (action === 'hold' ? ': on Hold. K-Desk will not send it.' : action === 'release' ? ': released. K-Desk can send it.' : ': back to the automatic choice.'), 'ok');
      return reloadHolds();
    }, function (e) { loading(''); status(/BAD_INPUT/.test((e && e.message) || '') ? 'Wage list number looks wrong (like 3208005014WL012952).' : errText(e), 'err'); });
  }
  function holdDetail(box, m) {
    var h = m.hold, view = pp.holdView;
    var seg = el('div', null, 'pp-seg'); seg.style.margin = '0 8px 8px 0';
    [['held', 'On Hold · ' + h.held.length], ['people', 'ABPS pending people · ' + h.people.length], ['send', 'On Send page'], ['released', 'Released · ' + h.all.filter(function (x) { return !x.held; }).length], ['all', 'All']].forEach(function (v) {
      if (v[0] === 'send' && !h.send_at) return;
      var b = el('button', v[1]); b.type = 'button'; if (view === v[0]) b.className = 'on';
      b.addEventListener('click', function (e) { e.stopPropagation(); pp.holdView = v[0]; render(); });
      seg.appendChild(b);
    });
    box.appendChild(seg);
    if (view === 'people') return peopleView(box, h);
    var add = el('span'); add.style.display = 'inline-flex'; add.style.gap = '6px'; add.style.flexWrap = 'wrap';
    var inp = el('input'); inp.placeholder = 'WL no. to hold (3208005014WL012952)'; inp.style.width = '260px'; inp.style.padding = '5px 8px';
    var ab = el('button', '⏸ Hold this WL', 'btn-light btn-small'); ab.type = 'button';
    ab.addEventListener('click', function (e) {
      e.stopPropagation(); var wl = String(inp.value || '').trim().toUpperCase(); if (!wl) return;
      var note = window.prompt('Why hold ' + shortWl(wl) + '? (optional)', 'No ABPS');
      if (note === null) return; holdSet(wl, 'hold', note);
    });
    [inp].forEach(function (x) { x.addEventListener('click', function (e) { e.stopPropagation(); }); });
    add.appendChild(inp); add.appendChild(ab); box.appendChild(add);
    var rows = h.all.filter(function (x) { return view === 'all' ? true : view === 'released' ? !x.held : view === 'send' ? x.held && x.in_send : x.held; });
    var note = el('div', 'K-Desk "Send Wage List for Payment" skips every wage list On Hold. Release one when the worker gets ABPS. Nothing is deleted on the portal.', 'muted');
    note.style.margin = '6px 0'; box.appendChild(note);
    if (!rows.length) { box.appendChild(el('div', view === 'held' ? 'No wage list is on Hold.' : 'Nothing here.', 'muted')); return box; }
    box.appendChild(table(['Wage list', 'Beneficiary', 'Job card', 'Why', 'No ABPS', 'Send page', ''], rows.slice(0, 800).map(function (x) {
      var why = el('div');
      if (x.verdict && x.verdict !== 'unverified') why.appendChild(tag(VERDICT[x.verdict][0], VERDICT[x.verdict][1]));
      else why.appendChild(x.reason ? tag(REASON[x.reason][0], REASON[x.reason][1]) : tag('Held by admin', 'bad'));
      if (x.verdict === 'unverified') why.appendChild(el('div', 'not checked on portal yet', 'pp-code'));
      else if (x.checked_at) why.appendChild(el('div', 'checked ' + fmtAt(x.checked_at), 'pp-code'));
      var act = el('span'); act.style.display = 'inline-flex'; act.style.gap = '4px';
      function btn(t, a, title) { var b = el('button', t, 'btn-light btn-small'); b.type = 'button'; b.title = title; b.style.whiteSpace = 'nowrap'; b.addEventListener('click', function (e) { e.stopPropagation(); holdSet(x.wl, a); }); act.appendChild(b); }
      if (x.held) btn('▶ Release', 'release', 'K-Desk can send this wage list again');
      else btn('⏸ Hold', 'hold', 'K-Desk will not send this wage list');
      if (x.manual && x.reason) btn('↺ Auto', 'auto', 'Forget the admin choice; follow the ABPS data again');
      var who = el('div');
      who.appendChild(el('div', x.ben || '—'));
      if (x.manual) who.appendChild(el('div', (x.manual === 'hold' ? 'Held' : 'Released') + ' by ' + (x.by || 'admin') + ' · ' + fmtAt(x.at) + (x.note ? ' · ' + x.note : ''), 'pp-code'));
      return [shortWl(x.wl), who, el('span', x.jcn || '—', 'pp-code'), why, noNames(x) || '—', x.in_send == null ? '—' : x.in_send ? 'Yes' : 'No', act];
    })));
    if (rows.length > 800) box.appendChild(el('div', 'First 800 of ' + rows.length + '. Excel has all.', 'muted'));
    return box;
  }

})();
