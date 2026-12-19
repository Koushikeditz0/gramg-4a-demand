/* =====================================================================
   Admin panel: Simple mode (2026-12-12).
   - Two modes: "simple" (Bengali home, short menu) and "full" (the panel as it was).
   - Default: GP Admin = simple, Super Admin = full. Anyone can switch (profile menu or the
     সহজ / পূর্ণ switch on the Simple home). Saved per user on this device (localStorage).
     ?mode=simple or ?mode=full in the URL also switches.
   - Nothing is removed: every page and button of Full mode is still there; Simple mode only
     shows a shorter menu, its own home page (#home) and one Bengali line on top of each page.
   - UI only. The database checks every call exactly as before.
   ROLLBACK: set ENABLED = false below (or delete the <script> tag) → the panel is exactly as before.
   ===================================================================== */
(function () {
  'use strict';
  var ENABLED = true;

  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function read(k) { try { return localStorage.getItem(k) || ''; } catch (_e) { return ''; } }
  function store(k, v) { try { localStorage.setItem(k, v); } catch (_e) { /* convenience only */ } }
  if (!ENABLED || !SB || !$('tab-home') || !$('homeTab')) return;

  var MODE_KEY = 'gramg2.uiMode.', GUIDE_KEY = 'gramg2.guideClosed.';
  var me = null, mode = null, last = null, guideForce = false;
  var urlMode = (/[?&]mode=(simple|full)\b/.exec(location.search) || [])[1] || '';
  var bnNum = function (n) { return Number(n || 0).toLocaleString('bn-IN'); };

  function shell() { return window.AdminShell || null; }
  function go(tab) { var s = shell(); if (s) s.go(tab); else { var b = document.querySelector('.tab[data-tab="' + tab + '"]'); if (b) b.click(); } }
  function current() { var s = shell(); return s ? s.current() : ''; }

  /* ------------------------------ words with a short Bengali meaning ------------------------------ */
  var TERMS = {
    'eKYC': 'আধার দিয়ে worker-এর পরিচয় যাচাই। না হলে মজুরি আটকে যেতে পারে।',
    'ABPS': 'আধার-ভিত্তিক payment। worker-এর আধার ব্যাংক account-এর সঙ্গে NPCI-তে জোড়া থাকলে টাকা সরাসরি যায়।',
    'Form 4A': 'কাজ চেয়ে আবেদনের ফর্ম (ডিমান্ড)। এর থেকেই Supervisor তালিকা বানান।',
    'Sansad': 'গ্রাম সংসদ, GP-র ভেতরের এক একটা এলাকা (গ্রাম নম্বর)।',
    'Job card': 'প্রতিটা পরিবারের কাজের কার্ড, নম্বর দেখতে WB-08-005-014-001/12 এর মতো।',
    'MR': 'Muster Roll, হাজিরা খাতা। কাজের দিনগুলোর হাজিরা এতে ভরা হয়।',
    'WL': 'Wage List, মজুরির তালিকা। MR ভরার পরে তৈরি হয়, তারপর payment-এ পাঠানো হয়।',
    'FTO': 'Fund Transfer Order, টাকা পাঠানোর আদেশ। এটা sign হলে টাকা worker-এর account-এ যায়।',
    'e-MB': 'Electronic Measurement Book, কাজের মাপ লেখার খাতা।',
    'PBA': 'আবাস যোজনার (IAY / বাংলার বাড়ি) কাজ।',
    'K-Desk': 'আমাদের Chrome extension, portal-এ ডিমান্ড আর অন্য কাজ নিজে থেকে বসিয়ে দেয়।'
  };
  var TERM_RE = new RegExp('(?<![A-Za-z])(' + Object.keys(TERMS).map(function (k) { return k.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&'); }).join('|') + ')(?![A-Za-z])', 'g');
  var tip = null;
  function closeTip() { if (tip) { tip.remove(); tip = null; } }
  function showTip(btn) {
    closeTip();
    tip = el('div', TERMS[btn.dataset.term] || '', 'termtip'); tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    var r = btn.getBoundingClientRect(), w = tip.offsetWidth;
    tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left)) + 'px';
    tip.style.top = (r.bottom + 6 + tip.offsetHeight > window.innerHeight ? r.top - tip.offsetHeight - 6 : r.bottom + 6) + 'px';
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('.term');
    if (t) { e.preventDefault(); e.stopPropagation(); if (tip && tip.dataset.for === t.dataset.term) closeTip(); else { showTip(t); tip.dataset.for = t.dataset.term; } return; }
    closeTip();
  }, true);
  window.addEventListener('scroll', closeTip, true);
  // text → nodes, every known word becomes a tappable word with its meaning
  function withTerms(text) {
    var f = document.createDocumentFragment(), s = String(text || ''), i = 0, m;
    TERM_RE.lastIndex = 0;
    while ((m = TERM_RE.exec(s))) {
      if (m.index > i) f.appendChild(document.createTextNode(s.slice(i, m.index)));
      var b = el('span', m[1], 'term'); b.setAttribute('role', 'button'); b.tabIndex = 0; b.dataset.term = m[1]; b.title = TERMS[m[1]]; f.appendChild(b);
      i = m.index + m[1].length;
    }
    if (i < s.length) f.appendChild(document.createTextNode(s.slice(i)));
    return f;
  }

  /* ------------------------------ mode ------------------------------ */
  function defaultMode(role) { return role === 'gp_admin' ? 'simple' : 'full'; }
  function userKey(k) { return k + ((me && me.username) || 'x'); }
  function decide() {
    if (urlMode) { store(userKey(MODE_KEY), urlMode); return urlMode; }
    var s = read(userKey(MODE_KEY));
    return s === 'simple' || s === 'full' ? s : defaultMode(me.role);
  }
  function apply(m) {
    mode = m;
    document.body.classList.toggle('ui-simple', m === 'simple');
    if (m !== 'simple') document.body.classList.remove('snav-more');
    var mb = $('modeBtn');
    if (mb) {
      mb.classList.remove('hidden');
      mb.textContent = m === 'simple' ? 'Full mode (পূর্ণ) — সব অপশন' : (me && me.role === 'super_admin' ? 'সহজ mode দেখুন (preview)' : 'সহজ mode (Simple)');
    }
    [].forEach.call(document.querySelectorAll('#tab-home .sh-mode button'), function (b) { b.classList.toggle('on', b.dataset.m === m); });
  }
  function setMode(m) {
    store(userKey(MODE_KEY), m); apply(m);
    if (m === 'simple') go('home'); else if (current() === 'home') go('today');
  }
  window.AdminSimple = { isOn: function () { return mode === 'simple'; }, setMode: setMode };

  function start(detail) {
    me = detail || window.AdminMe; if (!me || !me.role) return;
    apply(decide());
    // the start page is chosen by admin-shell.js (openStart) once the GP list is in; it asks isOn()
  }
  if (window.AdminMe) start(window.AdminMe);
  document.addEventListener('admin:me', function (e) { start(e.detail); });

  var mb = $('modeBtn');
  if (mb) mb.addEventListener('click', function () { $('profMenu').classList.add('hidden'); setMode(mode === 'simple' ? 'full' : 'simple'); });
  [].forEach.call(document.querySelectorAll('#tab-home .sh-mode button'), function (b) {
    b.addEventListener('click', function () { if (b.dataset.m !== mode) setMode(b.dataset.m); });
  });

  /* ------------------------------ short menu ------------------------------ */
  function icon(id) { var i = el('i'); i.innerHTML = '<svg class="ic"><use href="#' + id + '"/></svg>'; return i; }
  var NAV = [
    { h: 'কাজ' },
    { tab: 'home', t: 'আজকের কাজ', ic: 'ic-home', bar: 'আজ', badge: 'home' },
    { tab: 'dash', t: 'ডিমান্ড তালিকা', ic: 'ic-list', bar: 'তালিকা', badge: 'lists' },
    { tab: 'iaytrk', t: 'PBA (IAY)', ic: 'ic-books', bar: 'PBA', also: ['iay'] },
    { tab: 'photos', t: 'Account copy', ic: 'ic-bank', badge: 'phBadge' },
    { h: 'মানুষ ও জায়গা' },
    { tab: 'users', t: 'Supervisor ও login', ic: 'ic-userplus' },
    { act: 'search', t: 'Worker খুঁজুন', ic: 'ic-search' },
    { tab: 'masters', t: 'গ্রাম ও কাজের তালিকা', ic: 'ic-table' }
  ];
  var snav = el('nav', null, 'snav'); snav.setAttribute('aria-label', 'সহজ menu');
  var navBtns = {}, navBadges = {};
  NAV.forEach(function (n) {
    if (n.h) { snav.appendChild(el('small', n.h)); return; }
    var b = el('button', null, ''); b.type = 'button';
    b.appendChild(icon(n.ic)); b.appendChild(el('span', n.t));
    var em = el('em', ''); b.appendChild(em);
    if (n.bar) { b.dataset.bar = n.bar; b.setAttribute('aria-label', n.t); }
    if (n.tab) { navBtns[n.tab] = b; (n.also || []).forEach(function (a) { navBtns[a] = b; }); b.addEventListener('click', function () { document.body.classList.remove('snav-more'); go(n.tab); }); }
    if (n.act === 'search') b.addEventListener('click', function () { if (window.AdminSearch) window.AdminSearch.open(); });
    if (n.badge) navBadges[n.badge] = em;
    snav.appendChild(b);
  });
  var more = el('button', null, 'smore'); more.type = 'button'; more.dataset.bar = 'আরও';
  more.appendChild(icon('ic-gear')); more.appendChild(el('span', 'আরও অপশন')); more.appendChild(el('em', ''));
  more.addEventListener('click', function () {
    if (window.matchMedia && window.matchMedia('(max-width:899px)').matches) {   // phone: the full list is on the home page
      go('home'); var d = $('shMore'); d.open = true; setTimeout(function () { d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 50);
      return;
    }
    document.body.classList.toggle('snav-more');
  });
  snav.appendChild(more);
  var anchor = $('srchBtn');
  anchor.parentNode.insertBefore(snav, anchor.nextSibling);

  function lightNav(tab) {
    Object.keys(navBtns).forEach(function (k) { navBtns[k].classList.remove('on'); });
    if (navBtns[tab]) navBtns[tab].classList.add('on');
  }
  // Account copy badge follows the Full-mode badge
  var phB = $('phBadge');
  function syncPh() { navBadges.phBadge.textContent = phB && !phB.classList.contains('hidden') ? phB.textContent.trim() : ''; }
  if (phB && window.MutationObserver) new MutationObserver(syncPh).observe(phB, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  /* ------------------------------ one Bengali line on top of every page ------------------------------ */
  var LINES = {
    dash: 'Supervisor-রা যে ডিমান্ড তালিকা পাঠান, সব এখানে। দেখে নিয়ে K-Desk-এ পাঠান।',
    iaytrk: 'PBA (আবাস) কাজের হিসাব: কোন কাজের MR কবে, কী বাকি।',
    iay: 'PBA কাজ আর MB বই-এর পুরো তালিকা।',
    photos: 'Supervisor-দের পাঠানো passbook-এর ছবি দেখে Account নম্বর মিলিয়ে নিন।',
    users: 'Supervisor আর K-Desk login বানান, PIN বদলান, দরকারে বন্ধ করুন।',
    masters: 'গ্রামের (Sansad) স্থানীয় নাম, কাজের (Work) তালিকা আর Supervisor-এর নাম।',
    import: 'Portal-এর worker Excel upload করে worker list আনুন, আর backup নিন।',
    history: 'আগে কোন Excel কবে upload হয়েছে, তার হিসাব।',
    sreq: 'Supervisor-দের পাঠানো অনুরোধ আর নোট। দেখে উত্তর দিন।',
    marks: 'Supervisor যাঁদের মৃত বা Migrant বলেছেন, Accept বা Return করুন।',
    pmiss: 'Portal-এ নতুন বা মুছে যাওয়া worker, K-Desk-এর ABPS Sync থেকে পাওয়া।',
    pipeline: 'MR থেকে payment পর্যন্ত কোন কাজ কোথায় আটকে আছে।',
    wlcaste: 'WL-এর জাতিভিত্তিক (SC/ST/অন্য) হিসাব।',
    signup: 'যাঁরা link বা QR থেকে Supervisor login চেয়েছেন, Accept বা Reject করুন।',
    talk: 'Supervisor-দের সঙ্গে group chat (Setu Talk)।',
    regs: 'GP-র ৭টা register, PDF হিসেবে।',
    qlinks: 'বারবার দেখতে হয় এমন portal report-এর link, এক click-এ খোলে।',
    report: 'Portal-এর report থেকে তৈরি হিসাব। শুধু দেখার জন্য।'
  };
  function secOf(tab) { return /^rep-/.test(tab) ? $('tab-report') : $('tab-' + tab); }
  function lineFor(tab) {
    var key = /^rep-/.test(tab) ? 'report' : tab, txt = LINES[key]; if (!txt) return;
    var sec = secOf(tab); if (!sec) return;
    var box = sec.querySelector(':scope > .sline');
    if (!box) { box = el('div', null, 'sline'); sec.insertBefore(box, sec.firstChild); }
    box.innerHTML = ''; box.appendChild(el('span', null)).appendChild(withTerms(txt));
    var n = last ? last.tasks.filter(function (t) { return t.tab === key; }).length : 0;
    if (n) box.appendChild(el('span', 'আপনার কাজ বাকি: ' + bnNum(n), 'chip'));
  }

  /* ------------------------------ page switching ------------------------------ */
  [].forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () {
      var t = b.dataset.tab, on = t === 'home';
      $('tab-home').classList.toggle('hidden', !on);
      lightNav(t);
      if (on) {
        document.documentElement.lang = 'bn';
        var s = shell(); if (s) s.loadToday();
        loadGuide();
      } else lineFor(t);
    });
  });
  $('homeTab').addEventListener('click', function () { /* section shown above; admin-shell.js does the URL (#home) */ });

  /* ------------------------------ Simple home ------------------------------ */
  var WORK_TABS = { pipeline: 1, dash: 1 }, WAIT_TABS = { marks: 1, sreq: 1, signup: 1, pmiss: 1, photos: 1 };
  // Full mode says where a page is in the Full menu ("Team & Access → …"); Simple mode says what to do instead
  var SUB = { sreq: 'পড়ে উত্তর দিন বা কাজ শেষ বলে চিহ্ন দিন', signup: 'Accept করলে ওঁর login তৈরি হবে', marks: 'Accept বা Return করুন',
              photos: 'ছবি দেখে Account নম্বর মিলিয়ে নিন। ৩০ দিন পরে ছবি মুছে যায়।' };
  var BN_DIG = '০১২৩৪৫৬৭৮৯';
  function bnDigits(t) { return String(t || '').replace(/[0-9]/g, function (d) { return BN_DIG[d]; }); }
  function row(title, sub, right, tab) {
    var b = el('button', null, 'sh-row'); b.type = 'button';
    var l = el('span'); l.appendChild(el('b')).appendChild(withTerms(bnDigits(title))); if (sub) l.appendChild(el('small')).appendChild(withTerms(bnDigits(sub)));
    b.appendChild(l); b.appendChild(el('span', (right || 'খুলুন') + ' ›', 'r'));
    b.addEventListener('click', function (e) { if (e.target.closest('.term')) return; go(tab); });
    return b;
  }
  function card(cls, n, title, sub, rows, empty) {
    var c = el('div', null, 'sh-card ' + cls);
    c.appendChild(el('div', n == null ? '…' : bnNum(n), 'n' + (n === 0 ? ' zero' : '')));
    c.appendChild(el('h2', title)); c.appendChild(el('div', sub, 'sub'));
    if (rows.length) rows.forEach(function (r) { c.appendChild(r); }); else c.appendChild(el('div', empty, 'sh-empty'));
    return c;
  }
  function newLists(users) {
    var out = [];
    (users || []).forEach(function (u) {
      (u.lists || []).forEach(function (l) {
        if (l.submit_state === 'submitted' && !l.exported_at && !l.kdesk_loaded_at) out.push({ l: l, who: u.full_name || u.username });
      });
    });
    out.sort(function (a, b) { return String(b.l.submitted_at || '').localeCompare(String(a.l.submitted_at || '')); });
    return out;
  }

  function renderHome(data) {
    last = data;
    var tasks = data.tasks || [];
    var work = tasks.filter(function (t) { return WORK_TABS[t.tab]; });
    var wait = tasks.filter(function (t) { return WAIT_TABS[t.tab]; });
    var nl = newLists(data.users);
    if (navBadges.home) navBadges.home.textContent = tasks.length ? bnNum(tasks.length) : '';
    if (navBadges.lists) navBadges.lists.textContent = nl.length ? bnNum(nl.length) : '';
    var gpn = shell() ? shell().gpName() : '';
    $('shLine').textContent = 'আজ আপনার কী কী করতে হবে, সব এক জায়গায়।' + (gpn ? ' · ' + gpn : '');

    // ONE banner: the most urgent task only
    var B = $('shBanner'); B.innerHTML = '';
    var t0 = tasks[0];
    var ban = el('button', null, 'sh-banner ' + (t0 ? t0.state : 'done')); ban.type = 'button';
    ban.appendChild(el('span', null, 'dot'));
    var bt = el('span'); bt.appendChild(el('b')).appendChild(withTerms(t0 ? 'সবচেয়ে জরুরি: ' + bnDigits(t0.title) : 'আজ কোনো জরুরি কাজ নেই'));
    bt.appendChild(el('small')).appendChild(withTerms(t0 ? bnDigits(SUB[t0.tab] || t0.sub) : 'নতুন কিছু এলে এখানে সবার আগে দেখাবে।'));
    ban.appendChild(bt);
    if (t0) { ban.appendChild(el('span', 'দেখুন ›', 'go')); ban.addEventListener('click', function (e) { if (!e.target.closest('.term')) go(t0.tab); }); }
    if (data.opt && data.opt.stale) bt.appendChild(el('small', 'Internet সমস্যা: শেষ পাওয়া সংখ্যা দেখাচ্ছে। একটু পরে আবার খুলুন।'));
    B.appendChild(ban);

    // three cards
    var C = $('shCards'); C.innerHTML = '';
    C.appendChild(card('c1', work.length, 'আজকের কাজ', 'এখন যা আপনার হাতে',
      work.slice(0, 4).map(function (t) { return row(t.title, SUB[t.tab] || t.sub, null, t.tab); }),
      'এখন কোনো কাজ বাকি নেই। MR, WL বা তালিকার কাজ এলে এখানে দেখাবে।'));
    C.appendChild(card('c2', nl.length, 'নতুন তালিকা', 'Supervisor পাঠিয়েছেন, এখনো K-Desk-এ যায়নি',
      nl.slice(0, 4).map(function (x) { return row(x.l.work_name || 'নাম ছাড়া তালিকা', x.who, bnNum(x.l.workers) + ' জন', 'dash'); }),
      data.users && !data.users.length ? 'এই GP-তে এখনো কোনো Supervisor নেই। menu-র "Supervisor ও login" থেকে যোগ করুন।'
        : 'নতুন তালিকা নেই। Supervisor phone থেকে তালিকা পাঠালে এখানে দেখাবে।'));
    C.appendChild(card('c3', wait.length, 'অপেক্ষা বা সমস্যা', 'আটকে আছে, আপনার দেখা দরকার',
      wait.slice(0, 4).map(function (t) { return row(t.title, SUB[t.tab] || t.sub, null, t.tab); }),
      'কিছু আটকে নেই। Login চাওয়া, account copy বা অনুরোধ এলে এখানে দেখাবে।'));

    // one primary button
    var G = $('shGo');
    G.textContent = t0 ? 'প্রথম কাজটা দিয়ে শুরু করুন' : 'ডিমান্ড তালিকা খুলুন';
    $('shGoNote').textContent = t0 ? 'সবচেয়ে জরুরি কাজের পেজ খুলবে' : 'আজ কোনো কাজ বাকি নেই';
    G.onclick = function () { go(t0 ? t0.tab : 'dash'); };

    renderGuide();
    var cur = current(); if (cur && cur !== 'home') lineFor(cur);
  }
  var S = shell(); if (S) S.onToday(renderHome);

  /* ------------------------------ "আরও অপশন": every Full-mode page ------------------------------ */
  function buildMore() {
    var box = $('shMoreBody'); box.innerHTML = '';
    var total = 0;
    [].forEach.call(document.querySelectorAll('.side .tabs .grp'), function (g) {
      var head = g.querySelector('.ghead span'), items = [].slice.call(g.querySelectorAll('.tab, .sact')).filter(function (b) { return b.dataset.tab !== 'home'; });
      if (!items.length) return;
      var wrap = el('div', null, 'sh-mgrp'); wrap.appendChild(el('small', head ? head.textContent.trim() : ''));
      var chips = el('div', null, 'sh-chips');
      items.forEach(function (b) {
        var s = b.querySelector('span'), t = '';
        if (s) [].forEach.call(s.childNodes, function (n) { if (n.nodeType === 3) t += n.textContent; });
        t = (t || b.textContent).trim(); if (!t) return;
        var c = el('button', t); c.type = 'button';
        c.addEventListener('click', function () { if (b.tagName === 'A') window.open(b.href, '_blank', 'noopener'); else b.click(); });
        chips.appendChild(c); total++;
      });
      wrap.appendChild(chips); box.appendChild(wrap);
    });
    $('shMore').querySelector('summary').textContent = 'আরও অপশন (' + bnNum(total) + ')';
  }
  buildMore();

  /* ------------------------------ first-run guide (3 steps) ------------------------------ */
  var guide = { gp: null, names: null };
  function loadGuide() {
    var s = shell(), g = s && s.gpId(); if (!g) return;
    if (guide.gp === g && guide.names != null) { renderGuide(); return; }
    guide.gp = g; guide.names = null;
    SB.rpc('admin_get_village_names', { p_gp_id: g }).then(function (r) {
      if (guide.gp !== g) return;
      guide.names = (r || []).some(function (x) { return x && x.name; });
      renderGuide();
    }, function () { if (guide.gp === g) { guide.names = false; renderGuide(); } });
  }
  function renderGuide() {
    var box = $('shGuide'); box.innerHTML = '';
    if (!last || guide.names == null) return;
    var ds = (last.D && last.D.ds) || {};
    var steps = [
      { done: !!guide.names, t: 'GP-র তথ্য ঠিক করুন', s: 'গ্রামের (Sansad) স্থানীয় নাম আর কাজের তালিকা', go: function () { go('masters'); setTimeout(function () { var c = $('vnCard'); if (c) c.scrollIntoView({ behavior: 'smooth' }); }, 300); } },
      { done: !!(ds.last_import || ds.last_change), t: 'Worker list আনুন', s: 'Portal-এর worker Excel upload করুন', go: function () { go('import'); } },
      { done: !!(last.users && last.users.length), t: 'Supervisor যোগ করুন', s: 'নাম আর PIN দিয়ে phone app-এর login বানান', go: function () { go('users'); setTimeout(function () { var n = $('nuName'); if (n) n.focus(); }, 300); } }
    ];
    var doneN = steps.filter(function (x) { return x.done; }).length;
    var closed = read(userKey(GUIDE_KEY)) === '1';
    $('shGuideOpen').parentNode.classList.toggle('hidden', !(closed || doneN === 3) || guideForce);
    if ((closed || doneN === 3) && !guideForce) return;
    var w = el('div', null, 'sh-guide');
    var h = el('div', null, 'gh'); h.appendChild(el('b', 'শুরু করার ৩টি ধাপ'));
    var r = el('span'); r.appendChild(el('small', bnNum(doneN) + '/৩ হয়েছে · '));
    var x = el('button', 'বন্ধ করুন', 'linkbtn'); x.type = 'button';
    x.addEventListener('click', function () { store(userKey(GUIDE_KEY), '1'); guideForce = false; renderGuide(); });
    r.appendChild(x); h.appendChild(r); w.appendChild(h);
    var bar = el('div', null, 'sh-bar'); bar.appendChild(el('i')).style.width = Math.round(doneN / 3 * 100) + '%'; w.appendChild(bar);
    var grid = el('div', null, 'sh-steps'), nowSet = false;
    steps.forEach(function (st, i) {
      var now = !st.done && !nowSet; if (now) nowSet = true;
      var b = el('button', null, 'sh-st' + (st.done ? ' done' : now ? ' now' : '')); b.type = 'button';
      b.appendChild(el('span', st.done ? '✓' : bnNum(i + 1), 'c'));
      var t = el('span'); t.appendChild(el('b', st.t)); t.appendChild(el('small')).appendChild(withTerms(st.s));
      t.appendChild(el('span', st.done ? 'হয়ে গেছে' : now ? 'এখন করুন ›' : 'বাকি', 'tag'));
      b.appendChild(t);
      b.addEventListener('click', function (e) { if (!e.target.closest('.term')) st.go(); });
      grid.appendChild(b);
    });
    w.appendChild(grid); box.appendChild(w);
  }
  $('shGuideOpen').addEventListener('click', function () { guideForce = true; renderGuide(); $('shGuide').scrollIntoView({ behavior: 'smooth' }); });
  var gsel = $('gGp'); if (gsel) gsel.addEventListener('change', function () { guide.gp = null; if (current() === 'home') loadGuide(); });
})();
