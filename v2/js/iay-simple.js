/* =====================================================================
   PBA (IAY) Tracker: Simple mode (2026-12-12). Only when the Admin opens this page in
   Simple mode (iay.html?simple=1). Everything of the normal page is kept, folded under
   "আরও অপশন (PBA)". On top:
     1. one banner (the most urgent thing),
     2. "আজ শেষ হওয়া MR" card: today / yesterday / earlier not-filled MRs, and the two
        K-Desk buttons (Attendance, Payment only) = the same iay_job_create as the MR Summary
        list buttons, through iay.js sendJob (same confirm, same rows),
     3. chips with counts (the 8 boxes of "Today's work"), a tap opens the same list card,
     4. next 7 days (MR fill / new MR start).
   No new SQL: iay_pending_list, iay_jobs_list, iay_overview (already used by this page).
   ===================================================================== */
(function () {
  'use strict';
  if (!/[?&]simple=1\b/.test(location.search)) return;
  var SB = window.GramgSB, API = window.IayApi, IS = window.IaySummary;
  function $(id) { return document.getElementById(id); }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  if (!SB || !API) return;
  document.documentElement.classList.add('simple');
  document.documentElement.lang = 'bn';

  var BN = '০১২৩৪৫৬৭৮৯';
  function bn(n) { return String(Number(n || 0).toLocaleString('en-IN')).replace(/[0-9]/g, function (d) { return BN[d]; }); }
  var MON = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
  var WD = ['রবি', 'সোম', 'মঙ্গল', 'বুধ', 'বৃহঃ', 'শুক্র', 'শনি'];
  function parts(iso) { var p = String(iso || '').split('-'); return new Date(+p[0], p[1] - 1, +p[2]); }
  function bnDate(iso) { var d = parts(iso); return bn(d.getDate()) + ' ' + MON[d.getMonth()]; }
  function addDays(iso, n) { var d = parts(iso); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function hm(ts) { var d = new Date(ts), h = d.getHours(); return (h < 12 ? 'সকাল ' : h < 17 ? 'দুপুর ' : 'সন্ধ্যা ') + bn(h % 12 || 12) + ':' + ('0' + d.getMinutes()).slice(-2).replace(/[0-9]/g, function (x) { return BN[x]; }); }

  /* ------------------------------ layout: new top, old cards folded ------------------------------ */
  var app = document.querySelector('.app'), statusEl = $('status');
  var top = el('div', null, 'sp-top'); top.id = 'spTop';
  top.innerHTML =
    '<div class="sp-head"><span class="sp-fresh" id="spFresh">Phase report: …</span></div>' +
    '<div id="spBanner"></div>' +
    '<div class="card sp-hero"><div class="sp-ch"><h2 id="spHeroT">আজ শেষ হওয়া MR</h2><small>এগুলো K-Desk-এ পাঠান, PC-তে K-Desk নিজে portal-এ বসিয়ে দেবে</small></div>' +
    '<div class="sp-tabs" id="spWhich" role="group" aria-label="কোন MR"></div>' +
    '<div class="sp-big"><b id="spN">…</b><span id="spNTxt"></span></div>' +
    '<div class="sp-acts"><button type="button" class="btn-primary" id="spAttend">K-Desk-এ Attendance পাঠান</button>' +
    '<button type="button" class="sp-orange" id="spPay">K-Desk-এ Payment only পাঠান</button>' +
    '<button type="button" class="btn-light" id="spShow">তালিকা দেখুন</button></div>' +
    '<div class="sp-jobs" id="spJobs"></div>' +
    '<p class="sp-how">পাঠানোর পরে: PC-তে portal খুলুন → K-Desk → MR Attendance (বা MR Payment) panel → <b>Admin job</b> → Start।</p>' +
    '<div class="sp-list hidden" id="spList"><div class="sp-lh"><b id="spListT"></b><span><button type="button" class="btn-light btn-small" id="spXlsx">Excel</button> <button type="button" class="btn-light btn-small" id="spListX">বন্ধ</button></span></div><div class="table-wrap" id="spListTbl"></div></div>' +
    '</div>' +
    '<div class="sp-chips" id="spChips"></div>' +
    '<div class="card"><div class="sp-ch"><h2>আগামী ৭ দিন</h2><small>কোন দিন কতগুলো MR ভরতে হবে, কতগুলো নতুন MR শুরু</small></div><div class="sp-week" id="spWeek"></div></div>';
  app.insertBefore(top, statusEl.nextSibling);
  // the normal list card (opened by the chips / days) comes right under the new top
  var listCard = $('listCard'); top.appendChild(listCard);
  var more = el('details', null, 'sp-more'); more.id = 'spMore';
  more.appendChild(el('summary', 'আরও অপশন (PBA)'));
  more.appendChild(el('p', 'পুরো Tracker এখানে আছে, কিছুই বাদ যায়নি: GP বাছাই, Phase Report upload, MR Summary, K-Desk jobs, Next 35 days, GP-wise, Public link, Tampermonkey sync।', 'sp-note'));
  [].slice.call(app.children).forEach(function (c) { if (c.classList && c.classList.contains('card') && c !== listCard) more.appendChild(c); });
  app.appendChild(more);

  /* ------------------------------ state ------------------------------ */
  var which = 'today', counts = { today: null, yday: null, older: null }, rows = { today: [], yday: [], older: [] }, seq = 0, jobsToday = [];
  var WHICH = [['today', 'আজ শেষ'], ['yday', 'গতকাল শেষ'], ['older', 'আগে শেষ, এখনো ভরা হয়নি']];
  function srcOf(w, today) {   // iay_job_create / iay_pending_list source for each tab
    if (w === 'today') return { source: 'day', date: today, past: 0, title: 'আজ শেষ ' + today };
    if (w === 'yday') return { source: 'day', date: addDays(today, -1), past: 0, title: 'গতকাল শেষ ' + addDays(today, -1) };
    return { source: 'older', date: null, past: 1, title: 'আগে শেষ, ভরা হয়নি' };   // ended before yesterday, still not filled
  }
  WHICH.forEach(function (w) {
    var b = el('button', null, w[0] === which ? 'on' : ''); b.type = 'button'; b.dataset.w = w[0];
    b.appendChild(el('span', w[1])); b.appendChild(el('b', ''));
    b.addEventListener('click', function () { which = w[0]; paint(); });
    $('spWhich').appendChild(b);
  });

  function load() {
    var jc = API.selPrefix(), ov = API.ov(); if (!ov) return;
    var my = ++seq, today = ov.today;
    paintFresh(ov, jc);
    paintChips(ov, jc);
    paintWeek(jc, today);
    if (!jc) { counts = { today: null, yday: null, older: null }; paint(); return; }
    var calls = WHICH.map(function (w) {
      var s = srcOf(w[0], today);
      return SB.rpc('iay_pending_list', { p_jc_prefix: jc, p_kind: s.source, p_date: s.date, p_past: s.past }, { retry: true, timeout: 90000 })
        .then(function (r) { return r || []; }, function () { return null; });
    });
    calls.push(SB.rpc('iay_jobs_list', { p_jc_prefix: jc }, { retry: true }).then(function (r) { return r || []; }, function () { return []; }));
    Promise.all(calls).then(function (r) {
      if (my !== seq) return;
      WHICH.forEach(function (w, i) { rows[w[0]] = r[i] || []; counts[w[0]] = r[i] == null ? null : r[i].length; });
      jobsToday = (r[3] || []).filter(function (j) { return j.created_at && new Date(j.created_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === today && (j.kind === 'attend' || j.kind === 'pay'); });
      paint();
    });
  }

  function paintFresh(ov, jc) {
    var gps = (ov.gps || []).filter(function (g) { return !jc || g.jc_prefix === jc; });
    var reps = gps.map(function (g) { return g.report_at; }).filter(Boolean).sort(), oldest = reps[0];
    var fresh = oldest && new Date(oldest).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === ov.today;
    var f = $('spFresh'); f.className = 'sp-fresh' + (fresh ? '' : ' old');
    f.textContent = 'Phase report: ' + (!oldest ? 'এখনো আসেনি' : fresh ? 'আজ ' + hm(oldest) : bnDate(new Date(oldest).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })) + ' (পুরনো)');
    paintFresh.stale = !fresh;
  }

  function jobPill(j) {
    var name = j.kind === 'attend' ? 'Attendance' : 'Payment only';
    var st = { queued: 'K-Desk-এর অপেক্ষায়', running: 'চলছে ' + bn(j.ok + j.failed + j.skipped) + '/' + bn(j.total), done: bn(j.ok) + '/' + bn(j.total) + ' হয়েছে', cancelled: 'বাতিল' }[j.status] || j.status;
    return el('span', '#' + j.id + ' ' + name + ' · ' + st, 'sp-job ' + (j.status === 'done' ? 'ok' : j.status === 'cancelled' ? 'off' : 'wait'));
  }

  function paint() {
    var ov = API.ov(), jc = API.selPrefix(); if (!ov) return;
    [].forEach.call($('spWhich').querySelectorAll('button'), function (b) {
      b.classList.toggle('on', b.dataset.w === which);
      var n = counts[b.dataset.w]; b.querySelector('b').textContent = n == null ? '' : bn(n);
    });
    var n = counts[which], s = srcOf(which, ov.today);
    $('spHeroT').textContent = which === 'today' ? 'আজ শেষ হওয়া MR · ' + bnDate(ov.today) : which === 'yday' ? 'গতকাল শেষ হওয়া MR · ' + bnDate(s.date) : 'আগে শেষ হয়েছে, এখনো ভরা হয়নি';
    $('spN').textContent = !jc ? '–' : n == null ? '…' : bn(n);
    $('spNTxt').textContent = !jc ? 'একটা GP বাছুন (নিচে "আরও অপশন")। K-Desk job একটা GP-র জন্য হয়।'
      : n == null ? 'লোড হচ্ছে…' : n ? 'টা MR, portal-এ এখনো ভরা হয়নি' : 'কিছু বাকি নেই। এই দিনের সব MR ভরা হয়ে গেছে, বা এদিন কোনো MR শেষ হয়নি।';
    var can = !!jc && n > 0;
    $('spAttend').disabled = !can; $('spPay').disabled = !can; $('spShow').disabled = !can;
    var J = $('spJobs'); J.innerHTML = '';
    J.appendChild(el('span', 'আজকের K-Desk job:', 'sp-jt'));
    if (jobsToday.length) jobsToday.slice(0, 6).forEach(function (j) { J.appendChild(jobPill(j)); });
    else J.appendChild(el('span', 'আজ এখনো কিছু পাঠানো হয়নি', 'sp-jt'));
    if (!$('spList').classList.contains('hidden')) showList();
    paintBanner(ov, jc);
  }

  function paintBanner(ov, jc) {
    var B = $('spBanner'); B.innerHTML = '';
    var gps = (ov.gps || []).filter(function (g) { return !jc || g.jc_prefix === jc; });
    var od = gps.reduce(function (s, g) { return s + Number(g.fill_overdue || 0); }, 0);
    var att = jobsToday.some(function (j) { return j.kind === 'attend' && j.status !== 'cancelled'; });
    var pay = jobsToday.some(function (j) { return j.kind === 'pay' && j.status !== 'cancelled'; });
    var t = counts.today || 0, b = null;
    if (paintFresh.stale) b = ['late', 'আজকের Phase report এখনো আসেনি', 'Portal-এ Phase Report Update চালিয়ে নতুন Excel upload করুন ("আরও অপশন" → Upload Phase Report), নইলে নিচের সংখ্যা পুরনো।'];
    else if (t && !att && !pay) b = ['late', 'আজ ' + bn(t) + 'টা MR শেষ · K-Desk-এ এখনো পাঠানো হয়নি', 'নিচের বোতাম দিয়ে Attendance আর Payment only পাঠান।'];
    else if (t && att && !pay) b = ['warn', 'আজ ' + bn(t) + 'টা MR শেষ · Payment only এখনো পাঠানো হয়নি', 'Attendance পাঠানো হয়েছে। এবার Payment only পাঠান।'];
    else if (t && !att && pay) b = ['warn', 'আজ ' + bn(t) + 'টা MR শেষ · Attendance এখনো পাঠানো হয়নি', 'Payment only পাঠানো হয়েছে। Attendance-ও পাঠান।'];
    else if (od) b = ['warn', bn(od) + 'টা MR শেষ হয়ে গেছে, এখনো ভরা হয়নি', 'দেরি হলে মজুরি আটকে যায়। "আগে শেষ" বা "দেরি" দেখুন।'];
    if (!b) b = ['done', 'আজ PBA-তে জরুরি কিছু নেই', jc ? 'নতুন MR শেষ হলে এখানে সবার আগে দেখাবে।' : 'একটা GP বাছলে তার হিসাব দেখাবে।'];
    var d = el('div', null, 'sp-banner ' + b[0]); d.appendChild(el('span', null, 'dot'));
    var x = el('span'); x.appendChild(el('b', b[1])); x.appendChild(el('small', b[2])); d.appendChild(x);
    B.appendChild(d);
  }

  /* ------------------------------ list + Excel of exactly what will be sent ------------------------------ */
  function showList() {
    var r = rows[which] || [], t = $('spListTbl');
    $('spListT').textContent = $('spHeroT').textContent + ' (' + bn(r.length) + ')';
    t.innerHTML = '';
    if (IS && IS.renderList) { var tb = el('table'); t.appendChild(tb); IS.renderList(tb, r, 300); }
    $('spList').classList.remove('hidden');
  }
  $('spShow').addEventListener('click', function () { if ($('spList').classList.contains('hidden')) showList(); else $('spList').classList.add('hidden'); });
  $('spListX').addEventListener('click', function () { $('spList').classList.add('hidden'); });
  $('spXlsx').addEventListener('click', function () {
    var r = rows[which] || []; if (!r.length || !IS) return;
    IS.exportList(r, $('spHeroT').textContent, 'IAY_' + srcOf(which, API.ov().today).title.replace(/[^A-Za-z0-9-]+/g, '_'));
  });
  function send(kind) {
    var ov = API.ov(), jc = API.selPrefix(); if (!ov || !jc) return;
    var s = srcOf(which, ov.today);
    API.sendJob(jc, kind, s.source, s.date, s.past, s.title);   // same confirm + same job as the MR Summary list buttons
  }
  $('spAttend').addEventListener('click', function () { send('attend'); });
  $('spPay').addEventListener('click', function () { send('pay'); });
  document.addEventListener('iay:job', function () { setTimeout(load, 400); });

  /* ------------------------------ chips = the 8 boxes of "Today's work" ------------------------------ */
  var CHIPS = [['fill_overdue', 'দেরি, ভরা হয়নি', 'red'], ['fill_today', 'আজ ভরুন', 'red'], ['fill_tomorrow', 'কাল ভরুন', ''],
               ['mr_gap', 'নতুন MR এখনই', 'red'], ['mr_due5', '৫ দিনে নতুন MR', 'amb'], ['wl_pending', 'WL বাকি', 'amb'],
               ['no_mr', 'MR নেই', ''], ['done6', '৬ MR শেষ', 'gr']];
  function paintChips(ov, jc) {
    var C = $('spChips'); C.innerHTML = '';
    var gps = (ov.gps || []).filter(function (g) { return !jc || g.jc_prefix === jc; });
    CHIPS.forEach(function (c) {
      var n = gps.reduce(function (s, g) { return s + Number(g[c[0]] || 0); }, 0);
      var b = el('button', null, 'sp-chip ' + c[2] + (n ? '' : ' zero')); b.type = 'button';
      b.appendChild(el('span', c[1])); b.appendChild(el('b', bn(n)));
      b.addEventListener('click', function () { API.openList(c[0], null, c[1]); });
      C.appendChild(b);
    });
  }

  /* ------------------------------ next 7 days ------------------------------ */
  function paintWeek(jc, today) {
    var W = $('spWeek'); W.innerHTML = '';
    API.calendarFor(jc).then(function (cal) {
      W.innerHTML = '';
      var byDate = {}; (cal || []).forEach(function (c) { byDate[c.date] = c; });
      for (var i = 0; i < 7; i++) {
        var d = addDays(today, i), c = byDate[d] || { fill: 0, mr_start: 0 };
        var b = el('button', null, 'sp-day' + (i === 0 ? ' today' : '')); b.type = 'button';
        b.appendChild(el('b', i === 0 ? 'আজ' : WD[parts(d).getDay()] + ' ' + bn(parts(d).getDate())));
        b.appendChild(el('span', 'ভরুন ' + bn(c.fill || 0), c.fill ? 'f' : ''));
        b.appendChild(el('span', 'নতুন MR ' + bn(c.mr_start || 0)));
        (function (d, c) { b.addEventListener('click', function () { if (c.fill) API.openList('fill_on', d, bnDate(d) + ' — MR ভরুন'); else if (c.mr_start) API.openList('mr_start_on', d, bnDate(d) + ' — নতুন MR শুরু'); }); })(d, c);
        W.appendChild(b);
      }
    });
  }

  API.onRender(load);
})();
