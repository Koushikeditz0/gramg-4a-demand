/* =====================================================================
   Admin panel — 🤖 AI passbook check on the Account check page (2026-12-19).
   For every new account copy the photo Worker asks Cloudflare Workers AI to read
   the account no, IFSC and holder name from the passbook photo (POST /passbook).
   This file then:
     • fills an empty field with what AI read (Supervisor sent only a photo),
     • compares what will be saved with the photo and warns when something differs
       (account no, CIF given as account no, IFSC, name, usual digit count, same
       account on another worker's copy),
     • asks once more before Verify when a red warning is open.
   The Admin still looks at the photo and presses Verify; AI never saves anything.
   What AI read stays only in this browser tab (sessionStorage, gone when the tab closes).
   Hooks from admin.js: AiPassbook.open / refresh / close / tag / prefetch / gate.
   No SQL needed. Needs the Worker with the AI binding (cloudflare/gramg-photo-worker.js).
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!SB || !SB.photos || !SB.photos.passbook || !$('acvAcc') || !$('acvAi')) return;

  var KEY = 'gramg2.aipb';
  var cache = {}, wait = {}, tags = {}, filled = {}, off = '', cur = null, rows = [], queue = [], running = false;
  try { cache = JSON.parse(sessionStorage.getItem(KEY) || '{}') || {}; } catch (e) { cache = {}; }
  function save() { try { sessionStorage.setItem(KEY, JSON.stringify(cache)); } catch (e) {} }

  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function cleanAcc(v) { return String(v || '').replace(/\D+/g, ''); }
  function cleanIfsc(v) { return String(v || '').toUpperCase().replace(/[^A-Z0-9]+/g, ''); }
  function cleanName(v) { return String(v || '').toUpperCase().replace(/\s+/g, ' ').trim(); }
  function group4(v) { return String(v).replace(/(\d{4})(?=\d)/g, '$1 '); }
  function nameMatch(a, b) {   // same letter-pair score as admin.js
    function grams(s) { s = cleanName(s).replace(/[^A-Z]/g, ''); var g = {}, n = 0; for (var i = 0; i < s.length - 1; i++) { var k = s.substr(i, 2); g[k] = (g[k] || 0) + 1; n++; } return { g: g, n: n }; }
    var x = grams(a), y = grams(b); if (!x.n || !y.n) return null;
    var c = 0; Object.keys(x.g).forEach(function (k) { if (y.g[k]) c += Math.min(x.g[k], y.g[k]); });
    return Math.round(200 * c / (x.n + y.n));
  }
  // usual account-number length for some big banks (IFSC first 4 letters); only a soft (amber) hint
  var ACC_LEN = { SBIN: 11, PUNB: 16, BARB: 14, UBIN: 15, BKID: 15, UCBA: 14, CBIN: 10 };
  function ask(msg, yes) {
    return new Promise(function (res) {
      var box = $('askBox'), y = $('askYes'), n = $('askNo');
      $('askMsg').textContent = msg; y.textContent = yes || 'Yes'; y.className = 'btn-danger';
      function done(v) { box.classList.remove('show'); delete box.dataset.noEnter; y.onclick = n.onclick = box.onclick = null; res(v); }
      y.onclick = function () { done(true); }; n.onclick = function () { done(false); };
      box.onclick = function (e) { if (e.target === box) done(false); };
      box.dataset.noEnter = '1';   // Enter does not mean Yes here: press the red button on purpose
      box.classList.add('show'); n.focus();
    });
  }

  /* ------------------------------ reading ------------------------------ */
  var OFF_MSG = {
    AI_NOT_SET: 'AI চেক এখনো চালু হয়নি (Cloudflare-এ Worker update আর Workers AI binding বাকি)।',
    NOT_FOUND: 'AI চেক এখনো চালু হয়নি (Cloudflare-এ নতুন Worker code বসানো বাকি)।',
    AI_DAILY_CAP: 'আজকের AI চেকের সীমা শেষ। কাল আবার চলবে, ততক্ষণ নিজে মিলিয়ে নিন।'
  };
  function canRead(r) { return r && r.status === 'new' && r.path && SB.photos.isR2(r.path) && /\/r2w[^/]*\.jpg$/.test(r.path); }
  function read(r) {
    if (cache[r.id]) return Promise.resolve(cache[r.id]);
    if (off) return Promise.reject({ code: 'OFF' });
    if (wait[r.id]) return wait[r.id];
    wait[r.id] = SB.photos.passbook(r.path).then(function (res) {
      delete wait[r.id];
      cache[r.id] = { a: res.account_no || null, i: res.ifsc || null, n: res.holder_name || null, b: res.bank || null, c: res.cif_no || null };
      save(); updateTag(r.id); return cache[r.id];
    }, function (e) {
      delete wait[r.id];
      var code = e && e.code;
      if (OFF_MSG[code]) off = OFF_MSG[code];
      if (code === 'AI_UNREADABLE') { cache[r.id] = { none: true }; save(); updateTag(r.id); return cache[r.id]; }
      throw e;
    });
    return wait[r.id];
  }
  function pump() {
    if (running) return;
    var r = queue.shift(); if (!r) return;
    if (off) { queue = []; return; }
    running = true;
    read(r).catch(function () {}).then(function () { running = false; setTimeout(pump, 300); });
  }

  /* ------------------------------ checks ------------------------------ */
  function diffNode(want, have) {   // the photo's number, wrong / missing digits in red
    var w = el('span', null, 'ai-num');
    String(want).split('').forEach(function (ch, i) {
      if (i && i % 4 === 0 && /^\d+$/.test(want)) w.appendChild(document.createTextNode(' '));
      w.appendChild(el(ch === String(have || '').charAt(i) ? 'span' : 'b', ch));
    });
    return w;
  }
  function checks(r, ai) {
    var out = [], acc = cleanAcc($('acvAcc').value), ifsc = cleanIfsc($('acvIfsc').value), nm = cleanName($('acvHolder').value);
    if (ai.none) { out.push({ k: 'warn', t: 'AI ছবিটা পড়তে পারেনি (ঝাপসা বা অন্য পাতা)। নিজে মিলিয়ে নিন।' }); return out; }
    // account
    if (ai.c && acc && acc === ai.c) out.push({ k: 'bad', t: 'এটা CIF / Customer নম্বর মনে হচ্ছে, account নম্বর নয়।', fix: ai.a ? ['acvAcc', ai.a] : null });
    else if (!ai.a) out.push({ k: 'warn', t: 'ছবিতে account নম্বর পড়া গেল না, নিজে দেখুন।' });
    else if (!acc) out.push({ k: 'bad', t: 'Account নম্বর খালি। ছবিতে: ' + group4(ai.a), fix: ['acvAcc', ai.a] });
    else if (acc === ai.a) out.push({ k: 'ok', t: 'Account নম্বর ছবির সঙ্গে মিলেছে।' });
    else out.push({ k: 'bad', t: 'Account নম্বর ছবির সঙ্গে মেলেনি (' + acc.length + ' বনাম ' + ai.a.length + ' সংখ্যা)। ছবিতে: ', num: [ai.a, acc], fix: ['acvAcc', ai.a] });
    // IFSC
    if (!ai.i) out.push({ k: 'warn', t: 'ছবিতে IFSC পড়া গেল না, নিজে দেখুন।' });
    else if (!ifsc) out.push({ k: 'bad', t: 'IFSC খালি। ছবিতে: ' + ai.i, fix: ['acvIfsc', ai.i] });
    else if (ifsc === ai.i) out.push({ k: 'ok', t: 'IFSC ছবির সঙ্গে মিলেছে।' });
    else out.push({ k: 'bad', t: 'IFSC ছবির সঙ্গে মেলেনি। ছবিতে: ', num: [ai.i, ifsc], fix: ['acvIfsc', ai.i] });
    // usual length for the bank
    var need = ACC_LEN[(ifsc || ai.i || '').slice(0, 4)];
    if (need && acc && acc.length !== need) out.push({ k: 'warn', t: 'এই bank-এর account সাধারণত ' + need + ' সংখ্যার হয়, এখানে ' + acc.length + '।' });
    // names
    if (ai.n) {
      var m1 = nm ? nameMatch(nm, ai.n) : null;
      if (nm && m1 != null && m1 < 70) out.push({ k: 'warn', t: 'নাম ছবির সঙ্গে আলাদা। ছবিতে: ' + ai.n, fix: ['acvHolder', ai.n] });
      var m2 = nameMatch(ai.n, r.applicant_name);
      if (m2 != null && m2 < 60) out.push({ k: 'warn', t: 'Passbook-এর নাম (' + ai.n + ') worker-এর নামের সঙ্গে কম মেলে (' + m2 + '%)। ঠিক লোকের passbook তো?' });
    }
    // same account on another worker's copy (this GP's list)
    if (acc) {
      var twin = rows.filter(function (x) {
        return x.id !== r.id && (x.job_card_no !== r.job_card_no || x.applicant_no !== r.applicant_no) &&
          (cleanAcc(x.account_no) === acc || cleanAcc(x.sent_account_no) === acc) && x.status !== 'replaced';
      })[0];
      if (twin) out.push({ k: 'warn', t: 'এই account নম্বর আরেকজনের কপিতেও আছে: ' + (twin.applicant_name || '') + ' (' + twin.job_card_no + ')।' });
    }
    return out;
  }
  function badOf(r) { var ai = cache[r.id]; return ai ? checks(r, ai).filter(function (c) { return c.k === 'bad'; }) : []; }

  /* ------------------------------ drawing ------------------------------ */
  function setField(id, v) { var i = $(id); if (!i || i.disabled) return; i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }
  function draw(r) {
    var box = $('acvAi'); box.innerHTML = '';
    if (!r || r.status !== 'new') { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    var head = el('div', null, 'ai-hd'); head.appendChild(el('b', '🤖 AI চেক'));
    box.appendChild(head);
    if (!canRead(r)) { head.appendChild(el('span', 'পুরনো ছবি, AI পড়ে না', 'ai-st')); return; }
    var ai = cache[r.id];
    if (!ai) {
      if (off) { head.appendChild(el('span', '', 'ai-st')); box.appendChild(el('div', off, 'ai-row warn')); return; }
      head.appendChild(el('span', 'ছবি পড়ছে…', 'ai-st'));
      return;
    }
    var list = checks(r, ai), bad = list.filter(function (c) { return c.k === 'bad'; }).length, warn = list.filter(function (c) { return c.k === 'warn'; }).length;
    head.appendChild(el('span', bad ? '✕ ' + bad + 'টা মেলেনি' : warn ? '⚠ ' + warn + 'টা দেখে নিন' : '✔ সব মিলেছে, Verify চাপুন', 'ai-st ' + (bad ? 'bad' : warn ? 'warn' : 'ok')));
    list.forEach(function (c) {
      var row = el('div', null, 'ai-row ' + c.k);
      row.appendChild(el('span', (c.k === 'ok' ? '✔ ' : c.k === 'bad' ? '✕ ' : '⚠ ') + c.t));
      if (c.num) row.appendChild(diffNode(c.num[0], c.num[1]));
      if (c.fix) { var b = el('button', 'ছবিরটা বসান', 'ai-fix'); b.type = 'button'; b.onclick = function () { setField(c.fix[0], c.fix[1]); }; row.appendChild(b); }
      box.appendChild(row);
    });
    if (ai.b) box.appendChild(el('div', 'ছবিতে bank: ' + ai.b, 'ai-note'));
    box.appendChild(el('div', 'AI-র পড়া ভুল হতে পারে। ছবি দেখে নিজে মিলিয়ে তবেই Verify করুন।', 'ai-note'));
  }
  // after a fill, admin.js shows "✎ আপনি বদলেছেন"; say it was AI instead while the value is unchanged
  function markFilled(r) {
    var f = filled[r.id]; if (!f) return;
    [['acvAcc', 'acvAccEd'], ['acvIfsc', 'acvIfscEd'], ['acvHolder', 'acvHolderEd']].forEach(function (p) {
      if (f[p[0]] != null && $(p[0]).value === f[p[0]] && !$(p[0]).classList.contains('bad')) $(p[1]).textContent = '🤖 AI বসিয়েছে, ছবির সঙ্গে মিলিয়ে নিন';
    });
  }
  function fillEmpty(r, ai) {   // Supervisor sent only the photo: put what AI read into the empty boxes
    if (ai.none || r.status !== 'new') return;
    var f = {}, any = false;
    [['acvAcc', ai.a], ['acvIfsc', ai.i], ['acvHolder', ai.n]].forEach(function (p) {
      if (p[1] && !$(p[0]).value.trim()) { f[p[0]] = p[1]; any = true; }
    });
    filled[r.id] = f;
    if (any) Object.keys(f).forEach(function (id) { setField(id, f[id]); });
  }
  function tagText(ai, r) {
    if (!ai) return null;
    if (ai.none) return ['🤖 পড়া যায়নি', 'w'];
    var sent = cleanAcc(r.sent_account_no);
    if (!sent) return ai.a ? ['🤖 ছবি থেকে পড়া', 'b'] : ['🤖 পড়া যায়নি', 'w'];
    if (ai.c && sent === ai.c) return ['🤖 CIF দিয়েছে', 'r'];
    if (!ai.a) return ['🤖 account পড়া যায়নি', 'w'];
    var okA = sent === ai.a, okI = !ai.i || !r.sent_ifsc || cleanIfsc(r.sent_ifsc) === ai.i;
    return okA && okI ? ['🤖 মিলেছে', 'g'] : ['🤖 মেলেনি', 'r'];
  }
  function updateTag(id) {
    var t = tags[id]; if (!t) return;
    var v = tagText(cache[id], t.r); t.el.textContent = v ? v[0] : ''; t.el.className = v ? 'ac-tag ' + v[1] : 'hidden';
    if (cur && cur.id === id) { var r = cur; fillEmpty(r, cache[id]); draw(r); markFilled(r); }
  }

  /* ------------------------------ hooks ------------------------------ */
  window.AiPassbook = {
    open: function (r, all) {
      cur = r; rows = all || rows; draw(r);
      if (!canRead(r) || off) return;
      read(r).then(function (ai) { if (cur !== r) return; fillEmpty(r, ai); draw(r); markFilled(r); },
        function (e) {
          if (cur !== r) return;
          if (!off) { var box = $('acvAi'); box.appendChild(el('div', 'AI এই ছবিটা এখন পড়তে পারল না' + (e && e.code === 'NETWORK' ? ' (internet নেই)' : '') + '। নিজে মিলিয়ে নিন।', 'ai-row warn')); }
          else draw(r);
        });
    },
    refresh: function (r) { if (cur && r && cur.id === r.id && cache[r.id]) { draw(r); markFilled(r); } },
    close: function () { cur = null; },
    tag: function (r) {
      if (!canRead(r)) return null;
      var s = el('span', null, 'hidden'); tags[r.id] = { el: s, r: r }; updateTag(r.id); return s;
    },
    prefetch: function (list, all) {
      rows = all || rows;
      if (off) return;
      (list || []).filter(canRead).slice(0, 40).forEach(function (r) {
        if (!cache[r.id] && queue.indexOf(r) < 0) queue.push(r);
      });
      pump();
    },
    // before Verify: one more question when a red warning is open (resolves true = go on)
    gate: function (r) {
      var bad = badOf(r);
      if (!bad.length) return Promise.resolve(true);
      return ask('🤖 AI বলছে ' + bad.length + 'টা জিনিস ছবির সঙ্গে মেলেনি:\n• ' + bad.map(function (c) { return c.t.replace(/[:।]\s*ছবিতে:?\s*$/, '').replace(/ ছবিতে:.*$/, ''); }).join('\n• ') +
        '\n\nছবি দেখে আপনি নিশ্চিত হলে তবেই Verify করুন।', 'তবুও Verify');
    }
  };
})();
