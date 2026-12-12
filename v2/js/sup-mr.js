/* Gram Setu Supervisor app: 🔍 MR দেখো (2026-12-08)
   View only. The photo Worker reads the PUBLIC portal Muster Roll report (Citizen_html/Musternew.aspx)
   for the supervisor's own GP and sends back names + P/A per day + totals. Nothing is saved: not in
   Supabase, not on the phone. Closing the page clears it.
   Steps: ① work খোঁজা (code-এর শেষ কয়েকটা সংখ্যা বা নাম) → ② MR নং বাছা → ③ MR দেখা */
(function () {
  'use strict';
  var S = { works: [], work: null, rolls: [], busy: false, seq: 0 };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var $ = function (id) { return document.getElementById(id); };

  var CSS = '' +
    '#mrPage .ac-body{padding:12px;max-width:760px;margin:0 auto;}' +
    '.mr-q{display:flex;gap:8px;margin:4px 0 6px;}.mr-q input{flex:1;min-width:0;font:inherit;font-size:16px;padding:11px 12px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;}' +
    '.mr-q button{flex:none;}.mr-hint{font-size:12.5px;color:#64748b;margin:0 2px 10px;line-height:1.45;}' +
    '.mr-msg{margin:10px 0;padding:10px 12px;border-radius:12px;font-size:13.5px;line-height:1.45;background:#f1f5f9;color:#334155;}' +
    '.mr-msg.err{background:#fef2f2;color:#991b1b;}.mr-msg a{color:inherit;font-weight:700;}' +
    '.mr-item{display:block;width:100%;text-align:left;background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:11px 12px;margin:0 0 8px;font:inherit;color:#0f172a;cursor:pointer;}' +
    '.mr-item b{display:block;font-size:13.5px;word-break:break-all;}.mr-item small{display:block;font-size:12px;color:#64748b;margin-top:3px;line-height:1.35;}' +
    '.mr-crumb{font-size:12.5px;color:#475569;margin:2px 0 10px;line-height:1.4;}.mr-crumb button{border:0;background:none;color:#2563eb;font:inherit;font-weight:700;padding:0;cursor:pointer;}' +
    '.mr-head{background:#fff;border-radius:14px;padding:12px;margin-bottom:10px;border:1px solid #e2e8f0;}' +
    '.mr-head h3{margin:0 0 4px;font-size:15px;}.mr-head .ln{font-size:12.5px;color:#475569;line-height:1.5;word-break:break-word;}' +
    '.mr-sum{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:10px;}.mr-sum div{background:#f8fafc;border-radius:10px;padding:7px 4px;text-align:center;}' +
    '.mr-sum b{display:block;font-size:16px;}.mr-sum small{font-size:11px;color:#64748b;}' +
    '.mr-w{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:10px 12px;margin-bottom:8px;}' +
    '.mr-w .top{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;}.mr-w .nm{font-weight:800;font-size:14px;}' +
    '.mr-w .jc{font-size:11.5px;color:#64748b;}.mr-w .tot{flex:none;font-weight:800;font-size:13px;background:#eef2ff;color:#1b4f9c;border-radius:10px;padding:3px 8px;}' +
    '.mr-d{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0 4px;}.mr-d span{width:26px;text-align:center;font-size:12px;font-weight:800;border-radius:7px;padding:3px 0;background:#f1f5f9;color:#94a3b8;}' +
    '.mr-d span.P{background:#dcfce7;color:#166534;}.mr-d span.A{background:#fee2e2;color:#991b1b;}.mr-d span i{display:block;font-style:normal;font-size:9px;font-weight:600;opacity:.7;}' +
    '.mr-w .ft{font-size:11.5px;color:#64748b;line-height:1.45;}.mr-mob{color:#a16207;font-weight:700;}' +
    '.mr-scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;background:#fff;border:1px solid #cbd5e1;border-radius:10px;}' +
    '.mr-grid{border-collapse:collapse;font-size:12px;white-space:nowrap;}.mr-grid th{background:#5d7b9d;color:#fff;font-weight:700;padding:6px 7px;border:1px solid #458cc0;position:sticky;top:0;}' +
    '.mr-grid td{padding:5px 7px;border:1px solid #c8d6e5;color:#1e293b;}.mr-grid td.c{text-align:center;font-weight:700;}.mr-grid td.r{text-align:right;}' +
    '.mr-grid tr.mob td{background:#fffacd;}.mr-grid td.P{color:#15803d;}.mr-grid td.A{color:#dc2626;}.mr-grid tr.dl td{background:#5d7b9d;color:#fff;font-weight:700;}' +
    '.mr-grid td.nm{white-space:normal;min-width:140px;max-width:180px;}.mr-grid td.nm small{display:block;color:#2563eb;}.mr-swipe{font-size:11.5px;color:#64748b;margin:0 2px 6px;}' +
    '.mr-daily{font-size:12px;color:#475569;margin:6px 2px 14px;}' +
    '.mr-rl{background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;}' +
    '.mr-rl button{display:flex;width:100%;justify-content:space-between;align-items:center;gap:8px;border:0;border-bottom:1px solid #f1f5f9;background:#fff;padding:12px;font:inherit;color:#0f172a;cursor:pointer;text-align:left;}' +
    '.mr-rl button:last-child{border-bottom:0;}.mr-rl b{font-size:15px;}.mr-rl small{font-size:12.5px;color:#64748b;}.mr-rl button:after{content:"›";color:#94a3b8;font-size:20px;}' +
    '.mr-pick{display:flex;align-items:center;gap:8px;margin:0 0 10px;}.mr-pick select{flex:1;min-width:0;font:inherit;font-size:15px;font-weight:700;padding:10px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;}' +
    '.mr-pick button{flex:none;width:42px;height:42px;border:1px solid #cbd5e1;border-radius:12px;background:#fff;font-size:18px;cursor:pointer;}.mr-pick button:disabled{opacity:.35;}' +
    '.mr-tb{background:#fff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;}' +
    '.mr-r{display:grid;grid-template-columns:22px 1fr auto;gap:2px 8px;align-items:center;padding:8px 10px;border-bottom:1px solid #f1f5f9;}.mr-r:last-child{border-bottom:0;}' +
    '.mr-r .no{font-size:12px;color:#94a3b8;font-weight:700;}.mr-r .nm{font-size:13.5px;font-weight:800;line-height:1.25;}.mr-r .nm small{display:block;font-weight:500;font-size:11px;color:#64748b;}' +
    '.mr-r .tot{font-weight:800;font-size:13px;color:#1b4f9c;text-align:right;white-space:nowrap;}.mr-r .tot small{display:block;font-weight:600;font-size:11px;color:#64748b;}' +
    '.mr-r .pa{grid-column:2/4;font-family:ui-monospace,Menlo,monospace;font-size:13px;font-weight:800;}.mr-r .pa span,.mr-th .pa span{display:inline-block;width:20px;text-align:center;}' +
    '.mr-th .pa{font-family:ui-monospace,Menlo,monospace;color:#475569;padding-left:30px;}.mr-r .pa .P{color:#15803d;}.mr-r .pa .A{color:#dc2626;}.mr-r .pa .x{color:#cbd5e1;}' +
    '.mr-r.mob{background:#fffbeb;}.mr-th{display:flex;justify-content:space-between;padding:7px 10px;background:#f8fafc;font-size:11.5px;color:#64748b;font-weight:700;}';

  function build() {
    if ($('mrPage')) return;
    var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    var d = document.createElement('div');
    d.className = 'acpage'; d.id = 'mrPage'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
    d.innerHTML = '<div class="ac-top"><button class="btn-light btn-small" type="button" id="mrBack">← ফিরে যান</button><b>🔍 MR দেখো</b></div>' +
      '<div class="ac-body"><div id="mrView"></div></div>';
    document.body.appendChild(d);
    $('mrBack').onclick = back;
  }

  function show(html) { $('mrView').innerHTML = html; $('mrPage').scrollTop = 0; }
  function loading(t) { show('<div class="mr-msg">⏳ ' + esc(t) + '</div>'); }
  function errBox(e) {
    var code = (e && e.code) || '', d = (e && e.data) || {};
    var t = code === 'NETWORK' ? 'Internet নেই বা দুর্বল। আবার চেষ্টা করুন।'
      : code === 'TOO_FAST' ? 'খুব তাড়াতাড়ি অনেকবার খোঁজা হয়েছে। এক মিনিট পরে আবার চেষ্টা করুন।'
      : code === 'NOT_AUTHORIZED' ? 'এই login-এ MR দেখার অনুমতি নেই।'
      : code === 'NO_GP' ? 'আপনার login-এ GP বসানো নেই। Admin-কে বলুন।'
      : code === 'MR_NOT_FOUND' ? 'এই MR এখন portal-এ পাওয়া গেল না। আবার খুঁজে দেখুন।'
      : code === 'PORTAL' && d.blocked ? 'Portal এখন আমাদের server-কে report দিচ্ছে না (কিছুক্ষণের জন্য আটকে রেখেছে)। পরে আবার চেষ্টা করুন, অথবা নিচের link-এ phone থেকে সরাসরি portal খুলে "Muster Roll" দেখুন।'
      : code === 'PORTAL' || code === 'MR_NOT_READ' ? 'Portal-এর report এখন খুলছে না (ব্যস্ত বা বন্ধ)। কিছুক্ষণ পরে আবার চেষ্টা করুন।'
      : 'MR আনা গেল না (' + esc(code || 'error') + ')। আবার চেষ্টা করুন।';
    var link = d.gpUrl ? ' <a href="' + esc(d.gpUrl) + '" target="_blank" rel="noopener">Portal-এ নিজে খুলুন ›</a>' : '';
    var why = d.message ? '<br><small style="opacity:.75;word-break:break-word">' + esc(String(d.message).slice(0, 300)) + '</small>' : '';
    return '<div class="mr-msg err">' + t + link + why + '</div>';
  }
  function call(params, wait, then, onErr) {
    if (S.busy) return;
    S.busy = true; var my = ++S.seq; loading(wait);
    GramgSB.mr(params).then(function (r) { S.busy = false; if (my === S.seq) then(r); },
      function (e) { S.busy = false; if (my === S.seq) onErr(e); });
  }

  // ① search
  function searchView(msg) {
    S.work = null;
    show('<div class="mr-q"><input id="mrQ" inputmode="search" autocomplete="off" placeholder="Work code-এর শেষ সংখ্যা বা নাম" value="' + esc(S.q || '') + '">' +
      '<button class="btn-primary" type="button" id="mrGo">খুঁজুন</button></div>' +
      '<div class="mr-hint">যেমন 7775 বা DRAINAGE। শুধু আপনার GP-র যে MR ভরা হয়েছে (Filled) সেগুলো দেখাবে। শুধু দেখা যাবে, কিছু save হবে না।</div>' +
      (msg || '') + worksHtml());
    $('mrGo').onclick = find;
    $('mrQ').onkeydown = function (ev) { if (ev.key === 'Enter') find(); };
    bindWorks();
  }
  function worksHtml() {
    if (!S.works.length) return '';
    return S.works.map(function (w, i) {
      return '<button type="button" class="mr-item" data-i="' + i + '"><b>' + esc(w.code) + '</b><small>' + esc(w.name) + '</small></button>';
    }).join('');
  }
  function bindWorks() {
    Array.prototype.forEach.call(document.querySelectorAll('#mrView .mr-item[data-i]'), function (b) {
      b.onclick = function () { openWork(S.works[+b.getAttribute('data-i')]); };
    });
  }
  function find() {
    var q = ($('mrQ').value || '').trim();
    if (q.length < 3) { searchView('<div class="mr-msg err">কমপক্ষে ৩টে অক্ষর বা সংখ্যা লিখুন।</div>'); return; }
    S.q = q; S.works = [];
    call({ a: 'works', q: q }, 'Portal থেকে work খুঁজছে…', function (r) {
      S.works = r.works || [];
      searchView(S.works.length ? '' : '<div class="mr-msg">"' + esc(q) + '" দিয়ে আপনার GP-তে কোনো work পাওয়া গেল না।</div>');
      if (S.works.length === 1) openWork(S.works[0]);
    }, function (e) { searchView(errBox(e)); });
  }

  // ② muster rolls of one work
  function crumb(extra) {
    return '<div class="mr-crumb"><button type="button" id="mrToSearch">‹ খোঁজা</button> · <b>' + esc(S.work.code) + '</b>' + (extra || '') + '</div>';
  }
  function openWork(w) {
    S.work = w; S.rolls = [];
    call({ a: 'rolls', w: w.code }, 'Muster roll-এর list আনছে…', function (r) {
      S.rolls = r.rolls || []; rollsView();
    }, function (e) { show(crumb() + errBox(e)); bindCrumb(); });
  }
  function rollsView() {
    var w = S.work, list = S.rolls.slice().reverse();          // newest MR first
    show(crumb() + '<div class="mr-hint">' + esc(w.name) + '</div>' +
      (list.length ? '<div class="mr-rl">' + list.map(function (x) {
        return '<button type="button" data-r="' + esc(x.v) + '"><span><b>MR ' + esc(x.no) + '</b> <small>· ' + esc(x.from) + ' – ' + esc(x.to) + '</small></span></button>';
      }).join('') + '</div>' : '<div class="mr-msg">এই work-এ এখনও কোনো filled muster roll নেই।</div>'));
    bindCrumb();
    Array.prototype.forEach.call(document.querySelectorAll('#mrView .mr-rl button[data-r]'), function (b) {
      b.onclick = function () { openRoll(b.getAttribute('data-r')); };
    });
  }
  function bindCrumb() {
    var b = $('mrToSearch'); if (b) b.onclick = function () { searchView(''); };
    var r = $('mrToRolls'); if (r) r.onclick = rollsView;
  }

  // ③ one muster roll
  function openRoll(v) {
    S.cur = v;
    call({ a: 'roll', w: S.work.code, m: v }, 'Muster roll পড়ছে…', function (r) { rollView(r.roll || {}); },
      function (e) { show(crumb() + errBox(e)); bindCrumb(); });
  }
  function picker() {
    var list = S.rolls.slice().reverse(), at = list.map(function (x) { return x.v; }).indexOf(S.cur);
    return '<div class="mr-pick"><button type="button" id="mrPrev" title="আগের MR"' + (at < 0 || at >= list.length - 1 ? ' disabled' : '') + '>‹</button>' +
      '<select id="mrSel">' + list.map(function (x) {
        return '<option value="' + esc(x.v) + '"' + (x.v === S.cur ? ' selected' : '') + '>MR ' + esc(x.no) + ' · ' + esc(x.from) + ' – ' + esc(x.to) + '</option>';
      }).join('') + '</select>' +
      '<button type="button" id="mrNext" title="পরের MR"' + (at <= 0 ? ' disabled' : '') + '>›</button></div>';
  }
  function bindPicker() {
    var list = S.rolls.slice().reverse(), at = list.map(function (x) { return x.v; }).indexOf(S.cur);
    var sel = $('mrSel'); if (sel) sel.onchange = function () { openRoll(sel.value); };
    var p = $('mrPrev'); if (p) p.onclick = function () { if (list[at + 1]) openRoll(list[at + 1].v); };
    var n = $('mrNext'); if (n) n.onclick = function () { if (at > 0) openRoll(list[at - 1].v); };
  }
  function rollView(m) {
    var h = m.head || {}, cols = m.cols || [], rows = m.rows || [];
    var html = '<div class="mr-crumb"><button type="button" id="mrToSearch">‹ খোঁজা</button> · <button type="button" id="mrToRolls">‹ MR list</button> · <b>' + esc(S.work.code) + '</b></div>' +
      (S.rolls.length ? picker() : '') +
      '<div class="mr-head"><h3>MR ' + esc(h.mr) + ' · ' + esc(h.from) + ' – ' + esc(h.to) + '</h3>' +
      '<div class="ln">' + esc(h.name) + '</div>' +
      (h.mb ? '<div class="ln">MB ' + esc(h.mb) + (h.page ? ' · Page ' + esc(h.page) : '') + '</div>' : '') +
      '<div class="mr-sum"><div><b>' + rows.length + '</b><small>শ্রমিক</small></div><div><b>' + esc(m.mandays || '–') + '</b><small>মোট দিন</small></div>' +
      '<div><b>' + (m.cash ? '₹' + esc(m.cash) : '–') + '</b><small>মোট টাকা</small></div></div></div>';
    if (rows.length) {
      // same columns as the portal's Muster Roll page (bank columns left out); swipe left/right on the phone
      // one wage list for the whole MR (usual case) → shown once above, not in every row
      var wls = rows.map(function (x) { return x.wl; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }), oneWl = wls.length <= 1;
      var th = ['S.No', 'Name/RegNo', 'Caste', 'Village'].concat(cols, ['Total Attendance', 'Wage Per Day', 'Amt Due', 'Total Cash payment'], oneWl ? [] : ['Wagelist No.'], ['Status', 'Attendance By', 'eKyc Status']);
      if (oneWl) html += '<div class="mr-head" style="padding:9px 12px"><div class="ln">Wagelist No.: <b>' + esc(wls[0] || 'এখনও হয়নি') + '</b></div></div>';
      html += '<div class="mr-swipe">↔ পুরো table দেখতে ডানে-বাঁয়ে সরান। হলুদ সারি = Mobile হাজিরা।</div><div class="mr-scroll"><table class="mr-grid"><thead><tr>' +
        th.map(function (t) { return '<th>' + esc(t) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        rows.map(function (x) {
          return '<tr' + (x.mob ? ' class="mob"' : '') + '><td class="c">' + esc(x.n) + '</td><td class="nm">' + esc(x.name) + '<small>' + esc(x.reg) + '</small></td>' +
            '<td>' + esc(x.caste) + '</td><td>' + esc(x.vil) + '</td>' +
            (x.d || []).map(function (a) { var k = /^P$/i.test(a) ? 'P' : /^A$/i.test(a) ? 'A' : ''; return '<td class="c ' + k + '">' + esc(a) + '</td>'; }).join('') +
            '<td class="c">' + esc(x.tot) + '</td><td class="r">' + esc(x.wage) + '</td><td class="r">' + esc(x.amt) + '</td><td class="r">' + esc(x.cash) + '</td>' +
            (oneWl ? '' : '<td>' + esc(x.wl) + '</td>') + '<td>' + esc(x.st) + '</td><td>' + esc(x.by) + '</td><td>' + esc(x.ek) + '</td></tr>';
        }).join('') +
        ((m.daily || []).length ? '<tr class="dl"><td></td><td colspan="3" class="r">Daily Attendance</td>' + m.daily.map(function (n) { return '<td class="c">' + esc(n) + '</td>'; }).join('') + '<td colspan="' + (oneWl ? 7 : 8) + '"></td></tr>' : '') +
        '</tbody></table></div>';
    } else html += '<div class="mr-msg">এই MR-এ কোনো শ্রমিক পাওয়া গেল না।</div>';
    show(html); bindCrumb(); bindPicker();
  }

  function back() {
    if (S.busy) S.seq++;                           // ignore an answer still on its way
    S.busy = false;
    close();
  }
  function close() {
    S.works = []; S.work = null; S.rolls = []; S.q = '';
    if ($('mrView')) $('mrView').innerHTML = '';   // nothing stays on the phone
    if (typeof window.closePage === 'function') window.closePage('mrPage'); else $('mrPage').classList.remove('show');
  }
  window.openMrSearch = function () {
    if (!window.GramgSB || !GramgSB.mr) return;
    build(); searchView('');
    if (typeof window.openPage === 'function') window.openPage('mrPage'); else $('mrPage').classList.add('show');
    setTimeout(function () { var q = $('mrQ'); if (q) q.focus(); }, 50);
  };
})();
