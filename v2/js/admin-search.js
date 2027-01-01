// Admin: 🔍 search (Ctrl+K / "/") and the worker drawer (SQL v225: admin_find, admin_worker_card).
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  if (!SB || !$('gGp')) return;

  var NEED = 'Search needs SQL v225 (supabase/2026-11-18_admin_search_worker_card_v225.sql). Run it in the Supabase SQL Editor.';
  function gp() { return Number($('gGp').value) || null; }
  function missing(e) { return e && (e.status === 404 || /admin_find|admin_worker_card|PGRST202/.test((e.code || '') + (e.message || ''))); }
  function day(s) { if (!s) return ''; var d = new Date(s); return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' }); }
  function go(tab) { var b = document.querySelector('.tab[data-tab="' + tab + '"]'); if (b) b.click(); }

  /* ------------------------------ search box ------------------------------ */
  var box = el('div', null, 'srch-dim hidden'); box.id = 'srchBox';
  box.innerHTML = '<div class="srch" role="dialog" aria-label="Search"><div class="srch-in"><span>🔍</span>' +
    '<input id="srchQ" type="search" autocomplete="off" placeholder="Job Card, name, work code, list, MR or WL No…"><kbd>Esc</kbd></div>' +
    '<div class="srch-res" id="srchRes"></div><div class="srch-foot">↑↓ choose · Enter open · Ctrl+K anywhere</div></div>';
  document.body.appendChild(box);
  var items = [], pick = 0, seq = 0, timer = null, lastSearchGp = gp();

  function clearSearch() {
    clearTimeout(timer);
    seq++;
    $('srchQ').value = '';
    render(null);
    lastSearchGp = gp();
  }
  function open() {
    var g = gp(); if (!g) return;
    if (lastSearchGp !== g) clearSearch();
    box.classList.remove('hidden');
    setTimeout(function () {
      var q = $('srchQ');
      q.focus();
      q.select();
    }, 0);
  }
  function close() { box.classList.add('hidden'); }
  window.AdminSearch = { open: open };
  $('gGp').addEventListener('change', function () {
    clearSearch();
    closeDrawer();
  });
  box.addEventListener('click', function (e) { if (e.target === box) close(); });
  document.addEventListener('keydown', function (e) {
    var typing = /INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '');
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); open(); return; }
    if (e.key === '/' && !typing && box.classList.contains('hidden')) { e.preventDefault(); open(); return; }
    if (box.classList.contains('hidden')) {
      if (e.key === 'Escape' && dr.classList.contains('show')) {
        var openEds = dr.querySelectorAll('.jcd-ed:not(.hidden), .jcd-aced:not(.hidden)');
        if (openEds.length) {
          e.preventDefault();
          openEds.forEach(function (edEl) { edEl.classList.add('hidden'); });
          return;
        }
        closeDrawer();
      }
      return;
    }
    if (e.key === 'Escape') { close(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pick = Math.max(0, Math.min(items.length - 1, pick + (e.key === 'ArrowDown' ? 1 : -1))); mark(); }
    if (e.key === 'Enter' && items[pick]) { e.preventDefault(); items[pick].act(); }
  });
  $('srchQ').addEventListener('input', function () {
    clearTimeout(timer);
    lastSearchGp = gp();
    var q = this.value.trim();
    if (q.length < 2) { render(null); return; }
    timer = setTimeout(function () { find(q); }, 250);
  });
  function find(q) {
    var my = ++seq;
    lastSearchGp = gp();
    $('srchRes').innerHTML = '<div class="srch-msg">Searching…</div>';
    SB.rpc('admin_find', { p_gp_id: lastSearchGp, p_q: q }).then(function (r) { if (my === seq) render(r || {}); },
      function (e) { if (my !== seq) return; $('srchRes').innerHTML = ''; $('srchRes').appendChild(el('div', missing(e) ? NEED : 'Could not search: ' + (e.message || e.code), 'srch-msg')); });
  }
  function render(r) {
    var R = $('srchRes'); R.innerHTML = ''; items = []; pick = 0;
    if (!r) { R.appendChild(el('div', 'Type at least 2 letters. Searches this Gram Panchayat only.', 'srch-msg')); return; }
    function group(title, list, row) {
      if (!list || !list.length) return;
      R.appendChild(el('div', title, 'srch-h'));
      list.forEach(function (x) {
        var o = row(x), b = el('button', null, 'srch-it'); b.type = 'button';
        var l = el('span', null, 'l'); l.appendChild(el('b', o.t)); if (o.s) l.appendChild(el('small', o.s));
        b.appendChild(l); b.appendChild(el('span', o.r || '', 'r'));
        var it = { b: b, act: function () { close(); o.act(); } };
        b.addEventListener('click', it.act); b.addEventListener('mousemove', function () { pick = items.indexOf(it); mark(); });
        items.push(it); R.appendChild(b);
      });
    }
    group('Workers', r.workers, function (w) {
      return { t: w.name + (w.active ? '' : ' (inactive)'), s: w.job_card_no + ' · App ' + w.applicant_no,
               r: String(w.village_no).padStart(3, '0') + (w.village ? ' · ' + w.village : ''), act: function () { openDrawer(w.id, w.job_card_no); } };
    });
    group('Works', r.works, function (w) { return { t: w.name, s: w.code, r: 'Payment pipeline', act: function () { go('pipeline'); } }; });
    group('Lists', r.lists, function (l) { return { t: l.work_name || 'List', s: (l.full_name || l.username || '') + (l.work_code ? ' · ' + l.work_code : ''), r: l.state || '', act: function () { go('dash'); } }; });
    group('MR / Wage list', r.mrs, function (m) { return { t: 'MR ' + m.mr_no + (m.wl_no ? ' · ' + m.wl_no : ''), s: (m.name || '') + ' · ' + day(m.from) + '–' + day(m.to), r: m.filled ? 'filled' : 'not filled', act: function () { go('pipeline'); } }; });
    if (!items.length) R.appendChild(el('div', 'Nothing found.', 'srch-msg'));
    mark();
  }
  function mark() { items.forEach(function (x, i) { x.b.classList.toggle('on', i === pick); if (i === pick) x.b.scrollIntoView({ block: 'nearest' }); }); }

  /* ------------------------------ worker drawer ------------------------------ */
  var dr = el('aside', null, 'wdrawer'); dr.id = 'wDrawer'; dr.setAttribute('aria-label', 'Worker');
  // Phase A: Drawer closes ONLY with X or Esc (not by clicking the shade).
  var shade = el('div', null, 'wshade');
  document.body.appendChild(shade); document.body.appendChild(dr);
  function closeDrawer() { openSeq++; dr.classList.remove('show', 'jcd-busy'); shade.classList.remove('show'); }
  function sec(title, key) {
    var s = el('div', null, 'wsec');
    if (key) s.setAttribute('data-sec', key);
    s.appendChild(el('h4', title));
    dr.appendChild(s);
    return s;
  }
  function kv(s, k, v, cls) { var d = el('div', null, 'wkv'); d.appendChild(el('span', k)); d.appendChild(el('b', v == null || v === '' ? '—' : String(v), cls || '')); s.appendChild(d); }
  function tag(t, kind) { return el('span', t, 'stag ' + (kind || '')); }

  var jcCache = {};      // key: gp + ':' + jcNo.toUpperCase() -> card object
  var openSeq = 0;       // guards against stale responses on rapid clicks
  var curJcNo = '';      // currently shown Job Card number

  function drawSkeleton() {
    dr.innerHTML = '';
    var sh = el('div', null, 'jcd-skel-wrap');
    sh.innerHTML =
      '<div class="jcd-sk h2"></div><div class="jcd-sk sm"></div>' +
      '<div class="jcd-sk card lg"></div>' +
      '<div class="jcd-sk card"></div>' +
      '<div class="jcd-sk card sm"></div>';
    dr.appendChild(sh);
  }

  function replaceMemberDetailPlaceholders() {
    ['demand', 'pba', 'marks', 'data'].forEach(function (k) {
      var s = dr.querySelector('.wsec[data-sec="' + k + '"]');
      if (!s) return;
      var label = k === 'demand' ? 'Demand lists'
        : k === 'pba' ? 'PBA (IAY) work of this Job Card'
        : k === 'marks' ? 'Expired / Migrant marks'
        : 'Data';
      s.innerHTML = '';
      s.appendChild(el('h4', label));
      var sk = el('div', null, 'jcd-sk-inline');
      sk.innerHTML = '<div class="jcd-sk line"></div><div class="jcd-sk line short"></div>';
      s.appendChild(sk);
    });
  }

  function fetchJcRegister(g, jcNo) {
    if (!g || !jcNo) return Promise.resolve({ ok: true, card: null });
    var cacheKey = g + ':' + String(jcNo).toUpperCase();
    if (jcCache[cacheKey]) return Promise.resolve({ ok: true, card: jcCache[cacheKey] });
    return SB.rpc('admin_jc_register_lookup', { p_gp_id: g, p_q: jcNo }).then(function (cards) {
      var card = (cards || []).filter(function (x) {
        return String(x.job_card_no || '').toUpperCase() === String(jcNo).toUpperCase();
      })[0] || (cards || [])[0] || null;
      if (card) jcCache[cacheKey] = card;
      return { ok: true, card: card };
    }, function (e) {
      return { ok: false, err: e };
    });
  }

  function openDrawer(id, knownJcNo) {
    var g = gp(); if (!g) return;
    var seq = ++openSeq;
    var switchingSame = Boolean(knownJcNo && curJcNo && String(knownJcNo).toUpperCase() === curJcNo.toUpperCase() && dr.classList.contains('show'));
    if (switchingSame) {
      // Phase A: never leave the previous person's Bank account or Demand lists visible to be copied
      replaceMemberDetailPlaceholders();
    } else {
      curJcNo = '';
      drawSkeleton();
    }
    dr.classList.add('show'); shade.classList.add('show');

    var pCard = SB.rpc('admin_worker_card', { p_gp_id: g, p_worker_id: id });
    if (knownJcNo) {
      // Fetch admin_worker_card and Job Card Register in parallel; draw ONCE when both settle
      var pReg = fetchJcRegister(g, knownJcNo);
      Promise.all([pCard, pReg]).then(function (res) {
        if (seq !== openSeq) return;
        draw(res[0], res[1], seq);
      }, function (e) {
        if (seq !== openSeq) return;
        dr.innerHTML = ''; head('Worker', ''); dr.appendChild(el('div', missing(e) ? NEED : 'Could not load: ' + (e.message || e.code), 'muted'));
      });
    } else {
      // Caller didn't pass job_card_no: keep skeleton until both calls finish, then draw ONCE
      pCard.then(function (d) {
        if (seq !== openSeq) return;
        var jc = d && d.worker && d.worker.job_card_no;
        return fetchJcRegister(g, jc).then(function (regRes) {
          if (seq !== openSeq) return;
          draw(d, regRes, seq);
        });
      }, function (e) {
        if (seq !== openSeq) return;
        dr.innerHTML = ''; head('Worker', ''); dr.appendChild(el('div', missing(e) ? NEED : 'Could not load: ' + (e.message || e.code), 'muted'));
      });
    }
  }
  window.AdminSearch.openWorker = openDrawer;

  // a Job Card number in any table → that worker (or the search, when the Job Card has several people)
  var JC = /WB-\d{2}-\d{3}-\d{3}-\d{3}\/\d{1,4}/i;
  document.addEventListener('click', function (e) {
    var td = e.target && e.target.closest && e.target.closest('main td');
    if (!td || e.target.closest('button,a,input,select,label') || !gp()) return;
    var m = JC.exec(td.textContent || ''); if (!m) return;
    var rowText = (td.parentNode.textContent || '').toUpperCase();
    SB.rpc('admin_find', { p_gp_id: gp(), p_q: m[0] }).then(function (r) {
      var ws = ((r && r.workers) || []).filter(function (w) { return w.job_card_no.toUpperCase() === m[0].toUpperCase(); });
      var one = ws.length === 1 ? ws[0] : ws.filter(function (w) { return rowText.indexOf(String(w.name || '').toUpperCase()) >= 0; })[0];
      if (one) openDrawer(one.id, one.job_card_no || m[0]); else { open(); $('srchQ').value = m[0]; find(m[0]); }
    }, function () {});
  });
  function copyBtn(val, label) {
    var b = el('button', 'Copy', 'jcd-copy');
    b.type = 'button';
    b.title = 'Copy ' + (label || val);
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      var txt = String(val || '');
      var done = function () { b.textContent = '✓'; b.classList.add('ok'); setTimeout(function () { b.textContent = 'Copy'; b.classList.remove('ok'); }, 1200); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, done);
      else {
        var ta = document.createElement('textarea'); ta.value = txt; ta.style.cssText = 'position:fixed;opacity:0;';
        document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (er) {} ta.remove(); done();
      }
    });
    return b;
  }
  function kvCopy(s, k, v, label) {
    var d = el('div', null, 'wkv');
    d.appendChild(el('span', k));
    var r = el('span', null, 'jcd-kvr');
    r.appendChild(el('b', v == null || v === '' ? '—' : String(v)));
    if (v) r.appendChild(copyBtn(v, label || k));
    d.appendChild(r);
    s.appendChild(d);
  }
  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function maskAccountNo(acc) {
    var clean = String(acc || '').replace(/\s+/g, '');
    if (!clean) return '';
    return 'XXXX' + clean.slice(-4);
  }
  function jcEarliestAppliedDate(card) {
    var mems = (card && card.members) || [];
    var min = '';
    mems.forEach(function (m) {
      var d = m && m.applied_date ? String(m.applied_date).slice(0, 10) : '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!min || d < min)) min = d;
    });
    return min;
  }
  function head(opts, fallbackSub) {
    var h = el('div', null, 'whead jcd-head');
    if (typeof opts === 'string') {
      // Error / simple state
      var r1 = el('div', null, 'jcd-htop');
      r1.appendChild(el('span', 'VB-G RAM G · Gramin Rozgar Guarantee Card', 'jcd-hbrand'));
      var xErr = el('button', '✕', 'btn-light btn-small'); xErr.type = 'button'; xErr.setAttribute('aria-label', 'Close');
      xErr.addEventListener('click', closeDrawer);
      r1.appendChild(xErr);
      h.appendChild(r1);
      h.appendChild(el('h2', opts));
      if (fallbackSub) h.appendChild(el('div', fallbackSub, 'jcd-hline3'));
      dr.appendChild(h);
      return;
    }
    var o = opts || {};
    var top = el('div', null, 'jcd-htop');
    top.appendChild(el('span', 'VB-G RAM G · Gramin Rozgar Guarantee Card', 'jcd-hbrand'));
    var acts = el('div', null, 'jcd-hacts');
    if (typeof o.onPrint === 'function') {
      var pBtn = el('button', 'Print', 'btn-light btn-small jcd-pbtn');
      pBtn.type = 'button';
      pBtn.title = 'Print Job Card (A4 portrait)';
      pBtn.addEventListener('click', o.onPrint);
      acts.appendChild(pBtn);
    }
    var x = el('button', '✕', 'btn-light btn-small');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closeDrawer);
    acts.appendChild(x);
    top.appendChild(acts);
    h.appendChild(top);

    if (o.jcNo) {
      var row2 = el('div', null, 'jcd-hjc-row');
      row2.appendChild(el('span', o.jcNo, 'jcd-hjc'));
      if (o.isNew) row2.appendChild(tag('New', 'good'));
      row2.appendChild(copyBtn(o.jcNo, 'Job Card No'));
      h.appendChild(row2);
    }
    if (o.line3) {
      h.appendChild(el('div', o.line3, 'jcd-hline3'));
    }
    dr.appendChild(h);
  }
  function printJobCard(card, w, allWorkers, regDate, line3, isNew) {
    if (!card) return;
    var wByName = {};
    (allWorkers || []).forEach(function (x) {
      if (x && x.name) wByName[jcNorm(x.name)] = x;
    });
    var mems = card.members || [];
    var ordered = mems.filter(function (m) { return !m.is_deleted; })
      .concat(mems.filter(function (m) { return m.is_deleted; }));
    var headKey = jcNorm(card.head_name);

    var memberRows = ordered.map(function (m) {
      var mKey = jcNorm(m.name);
      var wm = wByName[mKey] || null;
      var badges = [];
      if (headKey && mKey === headKey) badges.push('<span class="b info">Head</span>');
      if (m.is_deleted) badges.push('<span class="b bad">Deleted</span>');
      var aadhaarLine = (wm && wm.aadhaar_name && letters(wm.aadhaar_name) !== letters(m.name))
        ? '<div class="sub warn">(Name as per Aadhaar: ' + escHtml(wm.aadhaar_name) + ')</div>' : '';

      var appText = wm && wm.applicant_no != null ? 'App ' + escHtml(wm.applicant_no) : '-';
      var gaParts = [m.gender || '', m.age ? (m.age + 'y') : ''].filter(Boolean);
      var gaText = gaParts.length ? escHtml(gaParts.join(' · ')) : '-';

      var statusParts = [];
      if (wm) {
        statusParts.push('<span class="b ' + (wm.active ? 'good' : 'bad') + '">' + (wm.active ? 'Active' : 'Inactive') + '</span>');
        if (typeof wm.ekyc === 'boolean') statusParts.push('<span class="b ' + (wm.ekyc ? 'good' : 'warn') + '">eKYC ' + (wm.ekyc ? '✓' : '✗') + '</span>');
        if (typeof wm.abps === 'boolean') statusParts.push('<span class="b ' + (wm.abps ? 'good' : 'warn') + '">ABPS ' + (wm.abps ? '✓' : '✗') + '</span>');
      } else {
        statusParts.push('<span class="muted">-</span>');
      }

      var bankHtml = '';
      if (wm && wm.account_no) {
        var masked = maskAccountNo(wm.account_no);
        bankHtml =
          '<div class="ac">' + escHtml(masked) + (wm.is_joint ? ' <span class="b bad">Joint</span>' : '') + '</div>' +
          '<div class="sub">' + escHtml(wm.bank_name || '-') + (wm.ifsc ? ' · <span class="mono">' + escHtml(wm.ifsc) + '</span>' : '') + '</div>';
      } else {
        bankHtml = '<span class="b bad">No account</span>';
      }

      var mobText = m.mobile_no
        ? (escHtml(m.mobile_no) + (m.mobile_belongs_to ? '<div class="sub">' + escHtml(m.mobile_belongs_to) + '</div>' : ''))
        : '<span class="muted">-</span>';

      return '<tr' + (m.is_deleted ? ' class="del"' : '') + '>' +
        '<td><div class="nm">' + escHtml(m.name || '') + ' ' + badges.join(' ') + '</div>' + aadhaarLine + '</td>' +
        '<td class="nowrap">' + appText + '</td>' +
        '<td class="nowrap">' + gaText + '</td>' +
        '<td>' + bankHtml + '</td>' +
        '<td class="nowrap">' + mobText + '</td>' +
        '<td><div class="st">' + statusParts.join(' ') + '</div></td>' +
        '</tr>';
    }).join('');

    var html = '<!doctype html><html><head><meta charset="utf-8"><title>' + escHtml(w.job_card_no || 'Job Card') + '</title>' +
      '<style>' +
      '@page{size:A4 portrait;margin:12mm;}' +
      '*{box-sizing:border-box;}' +
      'body{margin:0;font:12px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#0f172a;-webkit-print-color-adjust:exact;print-color-adjust:exact;}' +
      '.hdr{border-bottom:2px solid #0f172a;padding-bottom:8px;margin-bottom:10px;}' +
      '.brand{font-size:10px;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#475569;}' +
      '.jc-row{display:flex;align-items:center;gap:8px;margin:4px 0 3px;}' +
      '.jc{font:800 18px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;background:#f1f5f9;border:1px solid #cbd5e1;border-radius:6px;padding:3px 9px;color:#0f172a;}' +
      '.line3{font-size:12.5px;font-weight:600;color:#334155;}' +
      '.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:12px;}' +
      '.tile{border:1px solid #cbd5e1;border-radius:8px;padding:6px 9px;background:#f8fafc;}' +
      '.tile small{display:block;font-size:9.5px;text-transform:uppercase;letter-spacing:.4px;color:#64748b;}' +
      '.tile b{display:block;font-size:12.5px;margin-top:2px;color:#0f172a;}' +
      'table{width:100%;border-collapse:collapse;font-size:11px;}' +
      'th{text-align:left;font-size:9.5px;text-transform:uppercase;letter-spacing:.35px;color:#475569;background:#f1f5f9;border:1px solid #cbd5e1;padding:6px 7px;}' +
      'td{border:1px solid #cbd5e1;padding:6px 7px;vertical-align:top;}' +
      'tr{page-break-inside:avoid;}' +
      'tr.del{opacity:.65;}' +
      '.nm{font-weight:700;font-size:11.5px;}' +
      '.ac{font:700 11.5px/1.3 ui-monospace,SFMono-Regular,Menlo,monospace;}' +
      '.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}' +
      '.sub{font-size:10px;color:#475569;margin-top:2px;}' +
      '.sub.warn{color:#92400e;}' +
      '.muted{color:#64748b;}' +
      '.nowrap{white-space:nowrap;}' +
      '.st{display:flex;flex-wrap:wrap;gap:3px;}' +
      '.b{display:inline-block;padding:1px 5px;border-radius:999px;font-size:9.5px;font-weight:700;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;}' +
      '.b.good{background:#dcfce7;border-color:#86efac;color:#166534;}' +
      '.b.warn{background:#fef3c7;border-color:#fcd34d;color:#92400e;}' +
      '.b.bad{background:#fee2e2;border-color:#fca5a5;color:#991b1b;}' +
      '.b.info{background:#e0f2fe;border-color:#7dd3fc;color:#075985;}' +
      '</style></head><body>' +
      '<div class="hdr">' +
      '<div class="brand">VB-G RAM G · Gramin Rozgar Guarantee Card</div>' +
      '<div class="jc-row"><span class="jc">' + escHtml(w.job_card_no || '') + '</span>' + (isNew ? '<span class="b good">New</span>' : '') + '</div>' +
      '<div class="line3">' + escHtml(line3 || '') + '</div>' +
      '</div>' +
      '<div class="tiles">' +
      '<div class="tile"><small>Caste</small><b>' + escHtml(card.caste || '-') + '</b></div>' +
      '<div class="tile"><small>Reg. date</small><b>' + escHtml(regDate ? jcFmtDmy(regDate) : '-') + '</b></div>' +
      '<div class="tile"><small>Issued</small><b>' + escHtml(card.issue_date ? jcFmtDmy(card.issue_date) : '-') + '</b></div>' +
      '<div class="tile"><small>Status</small><b>' + escHtml(card.is_deleted ? 'Deleted' : 'Active') + '</b></div>' +
      '</div>' +
      '<table><thead><tr>' +
      '<th>Member</th><th>App No</th><th>Gender / Age</th><th>Bank / Account / IFSC</th><th>Mobile</th><th>Status</th>' +
      '</tr></thead><tbody>' + memberRows + '</tbody></table>' +
      '</body></html>';

    var frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
    frame.setAttribute('aria-hidden', 'true');
    document.body.appendChild(frame);
    var doc = frame.contentDocument || (frame.contentWindow && frame.contentWindow.document);
    if (!doc) { frame.remove(); return; }
    doc.open();
    doc.write(html);
    doc.close();
    var cleaned = false;
    function cleanup() { if (!cleaned) { cleaned = true; frame.remove(); } }
    try { frame.contentWindow.addEventListener('afterprint', cleanup); } catch (e) {}
    setTimeout(cleanup, 60000);
    setTimeout(function () {
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch (e) { cleanup(); }
    }, 50);
  }
  function letters(t) { return String(t || '').toUpperCase().replace(/[^A-Z]/g, ''); }
  function excelBankText(bank, acc, ifsc) {
    return [String(bank || '').trim(), String(acc || '').trim(), String(ifsc || '').trim()].join('\t');
  }
  var ACC_RE = /^\d{6,20}$/, IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
  var ifscCache = {};
  try { ifscCache = JSON.parse(sessionStorage.getItem('gramg2.ifsc') || '{}') || {}; } catch (e) { ifscCache = {}; }
  function lookupIfsc(code) {
    if (ifscCache[code] !== undefined) return Promise.resolve(ifscCache[code]);
    return fetch('https://ifsc.razorpay.com/' + encodeURIComponent(code)).then(function (res) {
      if (res.status === 404) return false;
      if (!res.ok) throw new Error('lookup');
      return res.json().then(function (j) { return { bank: j.BANK || '', branch: j.BRANCH || '', city: j.DISTRICT || j.CITY || '' }; });
    }).then(function (v) {
      ifscCache[code] = v;
      try { sessionStorage.setItem('gramg2.ifsc', JSON.stringify(ifscCache)); } catch (e) {}
      return v;
    });
  }
  function compressPassbook(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var maxSide = 1600, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        var scale = Math.min(1, maxSide / Math.max(w, h, 1));
        var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
        var cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
        var ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        function tryQ(q) {
          cv.toBlob(function (blob) {
            if (!blob) { reject(new Error('Could not read image.')); return; }
            if (blob.size <= 580000 || q <= 0.45) { resolve(blob); return; }
            tryQ(Math.max(0.45, q - 0.15));
          }, 'image/jpeg', q);
        }
        tryQ(0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Invalid image file.')); };
      img.src = url;
    });
  }
  function friendlyAccErr(e) {
    var code = (e && e.code) || '', msg = (e && e.message) || '', hint = (e && e.hint) || '';
    var all = code + ' ' + msg;
    if (/admin_save_worker_account|PGRST202|Could not find/i.test(all)) return 'Run SQL v292 in Supabase first.';
    if (/ACCOUNT_ALREADY_IN_USE/i.test(all)) return hint || 'This account number is already used by another worker in this GP.';
    if (/ACCOUNT_MARKED_JOINT/i.test(all)) return hint || 'This account number is marked Joint on another worker in this GP.';
    if (/ACCOUNT_ALREADY_EXISTS/i.test(all)) return hint || 'Only missing or Joint accounts can be updated here.';
    if (/NEED_REASON/i.test(all)) return hint || 'Enter a reason for changing this Joint account.';
    if (/BAD_ACCOUNT_NO/i.test(all)) return 'Account number must be 6–20 digits.';
    if (/BAD_IFSC/i.test(all)) return 'IFSC must be 11 characters (e.g. SBIN0001234).';
    if (/PHOTO_NOT_FOUND/i.test(all)) return 'Passbook photo upload could not be verified. Please try again.';
    if (code === '42501' || /NOT_AUTHORIZED/i.test(all)) return 'You are not allowed to update this GP.';
    return hint || msg || code || 'Could not save account.';
  }
  function buildAccountEditor(wm, isJointChange, jcNo) {
    var ed = el('div', null, 'jcd-aced hidden');
    ed.appendChild(el('div', isJointChange ? 'Change Joint account (queues for K-Desk)' : 'Add bank account (queues for K-Desk)', 'jcd-aced-h'));

    var inpAcc1 = document.createElement('input');
    inpAcc1.type = 'text'; inpAcc1.inputMode = 'numeric'; inpAcc1.maxLength = 20;
    inpAcc1.placeholder = 'Account No (6–20 digits)'; inpAcc1.autocomplete = 'off';

    var inpAcc2 = document.createElement('input');
    inpAcc2.type = 'text'; inpAcc2.inputMode = 'numeric'; inpAcc2.maxLength = 20;
    inpAcc2.placeholder = 'Re-enter Account No'; inpAcc2.autocomplete = 'off';
    inpAcc2.addEventListener('paste', function (e) { e.preventDefault(); });

    var inpIfsc = document.createElement('input');
    inpIfsc.type = 'text'; inpIfsc.maxLength = 11;
    inpIfsc.placeholder = 'IFSC (e.g. SBIN0001234)'; inpIfsc.autocomplete = 'off';
    inpIfsc.className = 'mono';

    var ifscInfo = el('small', '', 'jcd-ifsc-info muted');

    var inpBank = document.createElement('input');
    inpBank.type = 'text'; inpBank.maxLength = 120;
    inpBank.placeholder = 'Bank name (auto-filled from IFSC)';

    var inpReason = null;
    if (isJointChange) {
      inpReason = document.createElement('input');
      inpReason.type = 'text'; inpReason.maxLength = 200;
      inpReason.placeholder = 'Reason for changing Joint account (required)';
    }

    var photoWrap = el('label', null, 'jcd-aced-file');
    var photoLbl = el('span', 'Passbook photo (optional)');
    var inpFile = document.createElement('input');
    inpFile.type = 'file'; inpFile.accept = 'image/*';
    inpFile.addEventListener('change', function () {
      var f = inpFile.files && inpFile.files[0];
      photoLbl.textContent = f ? ('Photo: ' + f.name) : 'Passbook photo (optional)';
    });
    photoWrap.appendChild(photoLbl);
    photoWrap.appendChild(inpFile);

    var ifscSeq = 0;
    inpIfsc.addEventListener('input', function () {
      var code = String(inpIfsc.value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
      inpIfsc.value = code;
      var my = ++ifscSeq;
      if (!code) { ifscInfo.textContent = ''; ifscInfo.className = 'jcd-ifsc-info muted'; return; }
      if (!IFSC_RE.test(code)) {
        ifscInfo.textContent = code.length === 11 ? 'Invalid IFSC format (4 letters + 0 + 6 chars)' : '';
        ifscInfo.className = 'jcd-ifsc-info bad';
        return;
      }
      ifscInfo.textContent = 'Checking IFSC…'; ifscInfo.className = 'jcd-ifsc-info muted';
      lookupIfsc(code).then(function (v) {
        if (my !== ifscSeq) return;
        if (v === false) {
          ifscInfo.textContent = 'IFSC not found in bank directory';
          ifscInfo.className = 'jcd-ifsc-info bad';
          return;
        }
        ifscInfo.textContent = '🏦 ' + v.bank + (v.branch ? ' · ' + v.branch : '');
        ifscInfo.className = 'jcd-ifsc-info ok';
        if (v.bank && !inpBank.value.trim()) inpBank.value = v.bank;
      }, function () {
        if (my === ifscSeq) { ifscInfo.textContent = ''; ifscInfo.className = 'jcd-ifsc-info muted'; }
      });
    });

    var acts = el('div', null, 'jcd-aced-acts');
    var bSave = el('button', 'Save & Queue', 'btn-small'); bSave.type = 'button';
    var bCancel = el('button', 'Cancel', 'btn-light btn-small'); bCancel.type = 'button';
    var msg = el('small', '', 'muted');
    acts.appendChild(bSave); acts.appendChild(bCancel); acts.appendChild(msg);

    ed.appendChild(inpAcc1);
    ed.appendChild(inpAcc2);
    ed.appendChild(inpIfsc);
    ed.appendChild(ifscInfo);
    ed.appendChild(inpBank);
    if (inpReason) ed.appendChild(inpReason);
    ed.appendChild(photoWrap);
    ed.appendChild(acts);

    bCancel.addEventListener('click', function () { ed.classList.add('hidden'); });
    ed.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.stopPropagation(); ed.classList.add('hidden'); }
    });

    bSave.addEventListener('click', function () {
      var acc1 = String(inpAcc1.value || '').replace(/\D+/g, '');
      var acc2 = String(inpAcc2.value || '').replace(/\D+/g, '');
      var ifsc = String(inpIfsc.value || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
      var bank = String(inpBank.value || '').trim();
      var reason = inpReason ? String(inpReason.value || '').trim() : '';
      inpAcc1.value = acc1; inpAcc2.value = acc2; inpIfsc.value = ifsc;

      if (!ACC_RE.test(acc1)) { msg.textContent = 'Account No must be 6–20 digits.'; msg.className = 'bad'; inpAcc1.focus(); return; }
      if (acc1 !== acc2) { msg.textContent = 'Account numbers do not match.'; msg.className = 'bad'; inpAcc2.focus(); return; }
      if (!IFSC_RE.test(ifsc)) { msg.textContent = 'Enter a valid 11-character IFSC.'; msg.className = 'bad'; inpIfsc.focus(); return; }
      if (isJointChange && !reason) { msg.textContent = 'Enter a reason for changing this Joint account.'; msg.className = 'bad'; inpReason.focus(); return; }

      var g = gp();
      if (!g || !wm.id) return;
      bSave.disabled = true; bCancel.disabled = true;
      var file = inpFile.files && inpFile.files[0];

      var uploadStep = Promise.resolve({ path: null, size: null });
      if (file) {
        msg.textContent = 'Uploading photo…'; msg.className = 'muted';
        var uid = SB.userId && SB.userId();
        if (!uid) {
          bSave.disabled = false; bCancel.disabled = false;
          msg.textContent = 'Session not ready. Reload and try again.'; msg.className = 'bad';
          return;
        }
        uploadStep = compressPassbook(file).then(function (blob) {
          var prefix = (SB.photos && SB.photos.usesR2 && SB.photos.usesR2()) ? 'r2a' : 'a';
          var path = g + '/' + uid + '/' + prefix + wm.id + '_' + Date.now().toString(36) + '.jpg';
          return SB.photos.upload(path, blob).then(function () {
            return { path: path, size: blob.size };
          });
        });
      }

      uploadStep.then(function (up) {
        msg.textContent = 'Saving…'; msg.className = 'muted';
        return SB.rpc('admin_save_worker_account', {
          p_gp_id: g,
          p_worker_id: wm.id,
          p_account_no: acc1,
          p_ifsc: ifsc,
          p_bank_name: bank || null,
          p_reason: reason || null,
          p_photo_path: up.path,
          p_photo_size: up.size
        });
      }).then(function () {
        if (window.AdminBankQueue && typeof window.AdminBankQueue.reload === 'function') {
          window.AdminBankQueue.reload();
        }
        openDrawer(wm.id, jcNo);
      }, function (e) {
        bSave.disabled = false; bCancel.disabled = false;
        msg.textContent = friendlyAccErr(e);
        msg.className = 'bad';
      });
    });

    return { el: ed, focus: function () { inpAcc1.focus(); } };
  }
  function appendBankStrip(parent, wm, jcNo, allowEdit) {
    if (!wm) return;
    if (!wm.account_no) {
      if (!wm.id || allowEdit === false) return;
      var addRow = el('div', null, 'jcd-acc-addrow');
      var addBtn = el('button', '+ Add account', 'jcd-acc-btn'); addBtn.type = 'button';
      var addEd = buildAccountEditor(wm, false, jcNo);
      addBtn.addEventListener('click', function () {
        addEd.el.classList.toggle('hidden');
        if (!addEd.el.classList.contains('hidden')) addEd.focus();
      });
      addRow.appendChild(addBtn);
      parent.appendChild(addRow);
      parent.appendChild(addEd.el);
      return;
    }
    var box = el('div', null, 'jcd-bcard');
    var top = el('div', null, 'jcd-btop');
    var left = el('span', null, 'jcd-bnrow');
    left.appendChild(el('b', 'A/c: ' + wm.account_no, 'jcd-bno'));
    if (wm.is_joint) {
      var jTag = tag('Joint', 'bad');
      jTag.classList.add('jcd-joint');
      left.appendChild(jTag);
    }
    top.appendChild(left);
    var rightBtns = el('span', null, 'jcd-bacts');
    var jointEd = null;
    if (wm.is_joint && wm.id && allowEdit !== false) {
      jointEd = buildAccountEditor(wm, true, jcNo);
      var chgBtn = el('button', 'Change', 'jcd-acc-btn'); chgBtn.type = 'button';
      chgBtn.title = 'Enter a separate account for this Joint account (queues for K-Desk)';
      chgBtn.addEventListener('click', function () {
        jointEd.el.classList.toggle('hidden');
        if (!jointEd.el.classList.contains('hidden')) jointEd.focus();
      });
      rightBtns.appendChild(chgBtn);
    }
    var cb = copyBtn(excelBankText(wm.bank_name, wm.account_no, wm.ifsc), 'Bank, Account No & IFSC (Excel)');
    cb.classList.add('jcd-bcopy');
    rightBtns.appendChild(cb);
    top.appendChild(rightBtns);
    box.appendChild(top);

    if (wm.bank_name || wm.ifsc) {
      var sub = el('div', null, 'jcd-bsub');
      if (wm.bank_name) sub.appendChild(el('span', '🏦 ' + wm.bank_name, 'jcd-bpill'));
      if (wm.ifsc) sub.appendChild(el('span', 'IFSC: ' + wm.ifsc, 'jcd-bpill mono'));
      box.appendChild(sub);
    }
    parent.appendChild(box);
    if (jointEd) parent.appendChild(jointEd.el);
  }
  function draw(d, regRes, seq) {
    var w = d.worker || {};
    var a = d.account;
    // Fallback if SQL v290 hasn't populated inline worker fields yet
    if (a && !w.account_no) {
      w = Object.assign({}, w, {
        has_account: true,
        account_no: a.account_no,
        ifsc: a.ifsc,
        bank_name: a.bank
      });
    }
    var allWorkers = [w].concat(d.household || []);
    curJcNo = w.job_card_no || '';
    var regCard = (regRes && regRes.ok && regRes.card) ? regRes.card : null;
    var regDate = jcEarliestAppliedDate(regCard);
    var isNewCard = Boolean(regDate && regDate >= '2026-08-01');
    var headLabel = (regCard && regCard.head_name)
      ? (regCard.head_name + ' (Head)')
      : (w.name || 'Worker');
    var line3 = headLabel + ' · ' + String(w.village_no).padStart(3, '0') + (w.village ? ' · ' + w.village : '');

    dr.innerHTML = '';
    head({
      jcNo: w.job_card_no,
      isNew: isNewCard,
      line3: line3,
      onPrint: regCard ? function () {
        var latestCard = jcCache[gp() + ':' + String(w.job_card_no || '').toUpperCase()] || regCard;
        var latestRegDate = jcEarliestAppliedDate(latestCard);
        var latestNew = Boolean(latestRegDate && latestRegDate >= '2026-08-01');
        printJobCard(latestCard, w, allWorkers, latestRegDate, line3, latestNew);
      } : null
    });

    var jcSec = sec('Job Card Register', 'jc');
    loadJcDrawer(jcSec, w.job_card_no, w, allWorkers, seq, false, regRes);

    var s = sec('Demand lists', 'demand');
    if (!(d.lists || []).length) s.appendChild(el('div', 'Not in any list.', 'muted'));
    (d.lists || []).forEach(function (l) {
      var r = el('div', null, 'wlist');
      var t = el('div'); t.appendChild(el('b', l.work_name || 'List'));
      t.appendChild(el('small', (l.username || '') + (l.work_code ? ' · ' + l.work_code : '') + (l.from_date ? ' · from ' + day(l.from_date) + (l.work_days ? ', ' + l.work_days + ' days' : '') : '') +
                                 (l.list_status === 'archived' ? ' · old round' : '') + (l.in_list === false ? ' · removed from list' : '')));
      r.appendChild(t);
      var st = el('div', null, 'wst');
      st.appendChild(tag(l.state || '', l.state === 'submitted' ? 'good' : l.state === 'draft' ? 'warn' : ''));
      if (l.demand) st.appendChild(tag('Demand ' + l.demand, /ok|done|success/i.test(l.demand) ? 'good' : 'bad'));
      if (l.alloc) st.appendChild(tag('Alloc ' + l.alloc, /ok|done|success/i.test(l.alloc) ? 'good' : 'bad'));
      r.appendChild(st); s.appendChild(r);
    });

    if ((d.pba || []).length) {
      s = sec('PBA (IAY) work of this Job Card', 'pba');
      d.pba.forEach(function (p) { kv(s, p.work_code, (p.status || '') + ' · ' + p.mrs + ' MR' + (p.wl_no ? ' · ' + p.wl_no : '')); });
    }
    if ((d.marks || []).length) {
      s = sec('Expired / Migrant marks', 'marks');
      d.marks.forEach(function (m) { kv(s, m.reason + ' · ' + day(m.at), m.status + (m.admin_note ? ' · ' + m.admin_note : ''), m.status === 'returned' ? 'ok' : 'warn'); });
    }
    s = sec('Data', 'data');
    kv(s, 'Added', day(w.created_at)); kv(s, 'Last change', day(w.updated_at));
    if (!w.active) kv(s, 'Inactive since', day(w.inactive_at), 'bad');
    dr.appendChild(el('div', 'Tap any member name above to view their Demand lists.', 'muted wfoot'));
  }

  /* ------------------------------ Job Card Register inside Ctrl+K drawer (SQL v282) ------------------------------ */
  var JC_RELS = ['Self', 'Spouse', 'Relative', 'Others'];
  function jcFmtDmy(d) {
    if (!d) return '';
    var p = String(d).slice(0, 10).split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d;
  }
  function jcRecent(d, days) {
    if (!d) return false;
    var t = new Date(String(d).slice(0, 10)).getTime();
    return !isNaN(t) && (Date.now() - t) < days * 864e5;
  }
  function jcInit(name) {
    var p = String(name || '').trim().split(/\s+/);
    return ((p[0] || '')[0] || '?') + (p.length > 1 ? (p[p.length - 1][0] || '') : '');
  }
  function jcNorm(s) { return String(s || '').toUpperCase().replace(/[^A-Z]/g, ''); }
  function jcTile(grid, label, value, cls) {
    var t = el('div', null, 'jcd-tile' + (cls ? ' ' + cls : ''));
    t.appendChild(el('small', label)); t.appendChild(el('b', value || '-'));
    grid.appendChild(t);
  }
  function loadJcDrawer(box, jcNo, who, allWorkers, seq, forceReload, regRes) {
    function title() { box.innerHTML = ''; box.appendChild(el('h4', 'Job Card Register')); }
    if (!jcNo || !gp()) { title(); box.appendChild(el('div', 'No Job Card number.', 'muted')); return; }
    var wByName = {};
    (allWorkers || []).forEach(function (x) {
      if (x && x.name) wByName[jcNorm(x.name)] = x;
    });
    var cacheKey = gp() + ':' + String(jcNo).toUpperCase();

    function renderFallbackWorkers(noteText, warnCls) {
      title();
      if (noteText) box.appendChild(el('div', noteText, 'muted' + (warnCls ? ' ' + warnCls : '')));
      var list = (allWorkers || []).filter(function (x) { return x && x.name; }).slice();
      list.sort(function (a, b) {
        if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
        return Number(a.applicant_no || 0) - Number(b.applicant_no || 0);
      });
      if (!list.length) return;
      var meKey = jcNorm(who && who.name);
      list.forEach(function (wm) {
        var mKey = jcNorm(wm.name);
        var isMe = Boolean((who && who.id && wm.id === who.id) || (meKey && mKey === meKey));
        var row = el('div', null, 'jcd-m' + (!wm.active ? ' del' : '') + (isMe ? ' me' : ''));
        var line = el('div', null, 'jcd-line');
        line.appendChild(el('span', jcInit(wm.name).toUpperCase(), 'jcd-av'));
        var mid = el('div', null, 'jcd-mid');
        var nm = el('div', null, 'jcd-nm');
        if (wm.id && !isMe) {
          var nBtn = el('button', wm.name, 'jcd-nbtn'); nBtn.type = 'button';
          nBtn.title = 'View Bank account & Demand lists for ' + wm.name;
          nBtn.addEventListener('click', function () { openDrawer(wm.id, jcNo); });
          nm.appendChild(nBtn);
        } else {
          nm.appendChild(el('b', wm.name));
        }
        mid.appendChild(nm);
        if (wm.aadhaar_name && letters(wm.aadhaar_name) !== letters(wm.name)) {
          mid.appendChild(el('small', '(Name as per Aadhaar: ' + wm.aadhaar_name + ')', 'jcd-aadhaar'));
        }
        if (wm.applicant_no) mid.appendChild(el('small', 'App ' + wm.applicant_no));
        var stRow = el('div', null, 'jcd-st');
        stRow.appendChild(wm.active ? tag('Active', 'good') : tag('Inactive' + (wm.inactive_reason === 'portal_missing' ? ' · missing' : ''), 'bad'));
        if (typeof wm.ekyc === 'boolean') stRow.appendChild(tag('eKYC ' + (wm.ekyc ? '✓' : '✗'), wm.ekyc ? 'good' : 'warn'));
        if (typeof wm.abps === 'boolean') stRow.appendChild(tag('ABPS ' + (wm.abps ? '✓' : '✗'), wm.abps ? 'good' : 'warn'));
        if (wm.has_account === false) stRow.appendChild(tag('No account', 'bad'));
        if (wm.keep_active) stRow.appendChild(tag('Kept active', 'info'));
        if (wm.photo_returned) stRow.appendChild(tag('A/c copy returned', 'bad'));
        if (wm.active_mark) stRow.appendChild(tag(wm.active_mark, 'bad'));
        mid.appendChild(stRow);
        appendBankStrip(mid, wm, jcNo, Boolean(wm.active));
        line.appendChild(mid);
        row.appendChild(line);
        box.appendChild(row);
      });
    }

    function renderCard(card) {
      title();
      if (!card) {
        renderFallbackWorkers('Job Card Register not synced yet — showing Aadhaar & account status from workers.');
        return;
      }
      var mems = card.members || [];
      var act = mems.filter(function (m) { return !m.is_deleted; });
      var withMob = act.filter(function (m) { return m.mobile_no; }).length;
      var regDate = jcEarliestAppliedDate(card);

      // 1) Four tiles: Caste · Reg. date · Issued · Status
      var grid = el('div', null, 'jcd-grid');
      jcTile(grid, 'Caste', card.caste || '-', card.caste ? 'info' : '');
      jcTile(grid, 'Reg. date', regDate ? jcFmtDmy(regDate) : '-');
      jcTile(grid, 'Issued', card.issue_date ? jcFmtDmy(card.issue_date) : '-');
      jcTile(grid, 'Status', card.is_deleted ? 'Deleted' : 'Active', card.is_deleted ? 'bad' : 'good');
      box.appendChild(grid);

      // 2) One summary line: members + mobile count
      var sum = el('div', null, 'jcd-sum');
      sum.appendChild(el('span', act.length + ' active' + (mems.length > act.length ? ' · ' + (mems.length - act.length) + ' deleted' : '')));
      var cov = el('span', withMob + '/' + act.length + ' mobile', 'jcd-cov');
      sum.appendChild(cov);
      box.appendChild(sum);

      // 3) Unified member rows: clickable name + status tags + Aadhaar mismatch + subtle mobile line
      var headKey = jcNorm(card.head_name), meKey = jcNorm(who && who.name);
      act.concat(mems.filter(function (m) { return m.is_deleted; })).forEach(function (m) {
        var mKey = jcNorm(m.name);
        var wm = wByName[mKey] || null;
        var isMe = Boolean(meKey && mKey === meKey);
        var row = el('div', null, 'jcd-m' + (m.is_deleted ? ' del' : '') + (isMe ? ' me' : ''));
        var line = el('div', null, 'jcd-line');
        line.appendChild(el('span', jcInit(m.name).toUpperCase(), 'jcd-av ' + (m.gender === 'F' ? 'f' : m.gender === 'M' ? 'm' : '')));
        var mid = el('div', null, 'jcd-mid');
        var nm = el('div', null, 'jcd-nm');

        // Clickable member name to switch demand details below smoothly
        if (wm && wm.id && !isMe) {
          var nBtn = el('button', m.name, 'jcd-nbtn'); nBtn.type = 'button';
          nBtn.title = 'View Demand lists for ' + m.name;
          nBtn.addEventListener('click', function () { openDrawer(wm.id, jcNo); });
          nm.appendChild(nBtn);
        } else {
          nm.appendChild(el('b', m.name));
        }
        if (headKey && mKey === headKey) nm.appendChild(el('span', 'Head', 'stag info'));
        var newDate = m.applied_date || m.issue_date || card.issue_date;
        if (!m.is_deleted && m.entry_kind !== 'baseline' && jcRecent(newDate, 180)) {
          nm.appendChild(el('span', m.entry_kind === 'new_jc' ? 'New JC' : 'New applicant', 'stag warn'));
        }
        if (m.details_pending) nm.appendChild(el('span', 'Pending details', 'stag bad'));
        mid.appendChild(nm);

        // Name as per Aadhaar in brackets (ONLY shown when it differs from Job Card name)
        if (wm && wm.aadhaar_name && letters(wm.aadhaar_name) !== letters(m.name)) {
          mid.appendChild(el('small', '(Name as per Aadhaar: ' + wm.aadhaar_name + ')', 'jcd-aadhaar'));
        }

        // Meta line: App no · Gender · Age · Father/Husband
        var meta = [
          wm && wm.applicant_no ? 'App ' + wm.applicant_no : '',
          [m.gender, m.age ? m.age + 'y' : ''].filter(Boolean).join(' · '),
          m.father_name ? 'C/o ' + m.father_name : ''
        ].filter(Boolean).join('  ·  ');
        if (meta) mid.appendChild(el('small', meta));

        // Per-member status chips (Active / eKYC / ABPS / No account / Joint / Disabled / Minority / Alerts)
        var stRow = el('div', null, 'jcd-st');
        if (wm) {
          stRow.appendChild(wm.active ? tag('Active', 'good') : tag('Inactive' + (wm.inactive_reason === 'portal_missing' ? ' · missing' : ''), 'bad'));
          if (typeof wm.ekyc === 'boolean') stRow.appendChild(tag('eKYC ' + (wm.ekyc ? '✓' : '✗'), wm.ekyc ? 'good' : 'warn'));
          if (typeof wm.abps === 'boolean') stRow.appendChild(tag('ABPS ' + (wm.abps ? '✓' : '✗'), wm.abps ? 'good' : 'warn'));
          if (wm.has_account === false) stRow.appendChild(tag('No account', 'bad'));
          if (wm.keep_active) stRow.appendChild(tag('Kept active', 'info'));
          if (wm.photo_returned) stRow.appendChild(tag('A/c copy returned', 'bad'));
          if (wm.active_mark) stRow.appendChild(tag(wm.active_mark, 'bad'));
        }
        if (m.disabled) stRow.appendChild(tag('Disabled', 'info'));
        if (m.minority) stRow.appendChild(tag('Minority', 'info'));
        if (stRow.childNodes.length) mid.appendChild(stRow);
        if (wm) appendBankStrip(mid, wm, jcNo, !m.is_deleted);

        line.appendChild(mid);
        row.appendChild(line);

        if (m.is_deleted) {
          row.appendChild(el('small', '✕ Deleted' + (m.deleted_date ? ' · ' + jcFmtDmy(m.deleted_date) : '') + (m.deleted_reason ? ' · ' + m.deleted_reason : ''), 'jcd-delr'));
          box.appendChild(row); return;
        }

        // Subtle compact mobile line + Pending MIS badge + Copy + Edit button
        var mobLine = el('div', null, 'jcd-mline');
        var mobLeft = el('span', null, 'jcd-mleft');
        var mobTxt = el('span', '', 'jcd-mtxt');
        var pendTag = el('span', 'Pending MIS', 'stag warn jcd-pmis');
        var mobBtns = el('span', null, 'jcd-mbtns');
        var mobCopy = null;
        var editBtn = el('button', '', 'jcd-medit'); editBtn.type = 'button';
        mobLeft.appendChild(mobTxt);
        mobLeft.appendChild(pendTag);
        mobLine.appendChild(mobLeft);
        mobLine.appendChild(mobBtns);
        function paintMobLine(no, rel, src, pendingPush) {
          mobBtns.innerHTML = '';
          if (!no) {
            mobTxt.textContent = 'No mobile';
            mobTxt.className = 'jcd-mtxt empty';
            pendTag.style.display = 'none';
            editBtn.textContent = '+ Add mobile';
          } else {
            var metaSub = [rel || '', src === 'mis' ? 'MIS' : ''].filter(Boolean).join(' · ');
            mobTxt.textContent = '📞 ' + no + (metaSub ? ' · ' + metaSub : '');
            mobTxt.className = 'jcd-mtxt';
            pendTag.style.display = pendingPush ? '' : 'none';
            mobCopy = copyBtn(no, 'Mobile No');
            mobBtns.appendChild(mobCopy);
            editBtn.textContent = 'Edit';
          }
          mobBtns.appendChild(editBtn);
        }
        paintMobLine(m.mobile_no, m.mobile_belongs_to, m.mobile_src, m.mobile_pending_push);
        row.appendChild(mobLine);

        var ed = el('div', null, 'jcd-ed hidden');
        var inp = document.createElement('input');
        inp.type = 'tel'; inp.inputMode = 'numeric'; inp.maxLength = 10; inp.placeholder = '10-digit mobile'; inp.value = m.mobile_no || '';
        var rel = document.createElement('select'); rel.setAttribute('aria-label', 'Mobile No. Belongs to');
        var o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'Belongs to…'; rel.appendChild(o0);
        JC_RELS.forEach(function (v) { var o = document.createElement('option'); o.value = v; o.textContent = v; if (m.mobile_belongs_to === v) o.selected = true; rel.appendChild(o); });
        var bSave = el('button', 'Save', 'btn-small'); bSave.type = 'button';
        var bFam = act.length > 1 ? el('button', 'Save for family', 'btn-light btn-small') : null;
        if (bFam) { bFam.type = 'button'; bFam.title = 'Same number for all ' + act.length + ' active members of this Job Card'; }
        var msg = el('small', '', 'muted');
        ed.appendChild(inp); ed.appendChild(rel); ed.appendChild(bSave); if (bFam) ed.appendChild(bFam); ed.appendChild(msg);
        row.appendChild(ed);
        editBtn.addEventListener('click', function () { ed.classList.toggle('hidden'); if (!ed.classList.contains('hidden')) inp.focus(); });

        function doSave(fam) {
          bSave.disabled = true; if (bFam) bFam.disabled = true;
          msg.textContent = 'Saving…'; msg.className = 'muted';
          var raw = (inp.value || '').trim();
          SB.rpc('admin_jc_set_mobile', {
            p_member_id: m.id, p_mobile: raw, p_apply_family: !!fam, p_belongs_to: raw ? (rel.value || null) : null
          }).then(function (res) {
            bSave.disabled = false; if (bFam) bFam.disabled = false;
            if (fam) { delete jcCache[cacheKey]; loadJcDrawer(box, jcNo, who, allWorkers, seq, true); return; }
            m.mobile_no = res && res.mobile_no; m.mobile_belongs_to = res && res.mobile_belongs_to; m.mobile_src = 'admin';
            m.mobile_pending_push = Boolean(m.mobile_no);
            paintMobLine(m.mobile_no, m.mobile_belongs_to, m.mobile_src, m.mobile_pending_push);
            ed.classList.add('hidden');
            var n2 = act.filter(function (x) { return x.mobile_no; }).length;
            cov.textContent = n2 + '/' + act.length + ' mobile';
          }, function (e) {
            bSave.disabled = false; if (bFam) bFam.disabled = false;
            msg.textContent = (e && (e.hint || e.message || e.code)) || 'Could not save';
            msg.className = 'bad';
          });
        }
        bSave.addEventListener('click', function () { doSave(false); });
        if (bFam) bFam.addEventListener('click', function () { doSave(true); });
        inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') doSave(false); if (e.key === 'Escape') { e.stopPropagation(); ed.classList.add('hidden'); } });
        box.appendChild(row);
      });
    }

    function showRegErr(e) {
      var s = ((e && e.code) || '') + ' ' + ((e && e.message) || '');
      renderFallbackWorkers(/jc_register|PGRST202|Could not find/i.test(s) ? 'Run SQL v282 in Supabase to enable.' : 'Could not load register — showing Aadhaar & account status from workers.', 'wwarn');
    }

    if (!forceReload && regRes) {
      if (regRes.ok) renderCard(regRes.card);
      else showRegErr(regRes.err);
      return;
    }

    if (!forceReload && jcCache[cacheKey]) {
      renderCard(jcCache[cacheKey]);
      return;
    }

    SB.rpc('admin_jc_register_lookup', { p_gp_id: gp(), p_q: jcNo }).then(function (cards) {
      if (seq && seq !== openSeq) return;
      var card = (cards || []).filter(function (x) { return String(x.job_card_no || '').toUpperCase() === String(jcNo).toUpperCase(); })[0] || (cards || [])[0] || null;
      if (card) jcCache[cacheKey] = card;
      renderCard(card);
    }, function (e) {
      if (seq && seq !== openSeq) return;
      showRegErr(e);
    });
  }
})();
