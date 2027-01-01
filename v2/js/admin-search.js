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
        var openEds = dr.querySelectorAll('.jcd-ed:not(.hidden)');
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
    ['bank', 'demand', 'pba', 'marks', 'data'].forEach(function (k) {
      var s = dr.querySelector('.wsec[data-sec="' + k + '"]');
      if (!s) return;
      var label = k === 'bank' ? 'Bank account'
        : k === 'demand' ? 'Demand lists'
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
  function head(t, s, copyVal) {
    var h = el('div', null, 'whead'), l = el('div');
    l.appendChild(el('h2', t));
    if (s) {
      var sub = el('div', null, 'muted jcd-hsub');
      sub.appendChild(el('span', s));
      if (copyVal) sub.appendChild(copyBtn(copyVal, 'Job Card No'));
      l.appendChild(sub);
    }
    var x = el('button', '✕', 'btn-light btn-small'); x.addEventListener('click', closeDrawer);
    h.appendChild(l); h.appendChild(x); dr.appendChild(h);
  }
  function letters(t) { return String(t || '').toUpperCase().replace(/[^A-Z]/g, ''); }
  function excelBankText(bank, acc, ifsc) {
    return [String(bank || '').trim(), String(acc || '').trim(), String(ifsc || '').trim()].join('\t');
  }
  function jointOthersLabel(others) {
    if (!Array.isArray(others) || !others.length) return '';
    return others.map(function (o) {
      return (o.name || 'Worker') + (o.applicant_no != null ? ' (App ' + o.applicant_no + ')' : '');
    }).join(', ');
  }
  function appendBankStrip(parent, wm) {
    if (!wm || !wm.account_no) return;
    var box = el('div', null, 'jcd-bcard');
    var top = el('div', null, 'jcd-btop');
    top.appendChild(el('b', 'A/c: ' + wm.account_no, 'jcd-bno'));
    var cb = copyBtn(excelBankText(wm.bank_name, wm.account_no, wm.ifsc), 'Bank, Account No & IFSC (Excel)');
    cb.classList.add('jcd-bcopy');
    top.appendChild(cb);
    box.appendChild(top);

    if (wm.bank_name || wm.ifsc) {
      var sub = el('div', null, 'jcd-bsub');
      if (wm.bank_name) sub.appendChild(el('span', '🏦 ' + wm.bank_name, 'jcd-bpill'));
      if (wm.ifsc) sub.appendChild(el('span', 'IFSC: ' + wm.ifsc, 'jcd-bpill mono'));
      box.appendChild(sub);
    }
    parent.appendChild(box);

    if (wm.is_joint) {
      var jOthers = jointOthersLabel(wm.joint_others);
      var jTxt = jOthers
        ? ('Joint with: ' + jOthers)
        : ('Marked Joint' + (wm.joint_note ? ' · ' + wm.joint_note : ''));
      parent.appendChild(el('small', jTxt, 'jcd-jnote'));
    }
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
    dr.innerHTML = '';
    head(w.name || 'Worker', w.job_card_no + ' · ' + String(w.village_no).padStart(3, '0') + (w.village ? ' · ' + w.village : ''), w.job_card_no);

    var jcSec = sec('Job Card Register', 'jc');
    loadJcDrawer(jcSec, w.job_card_no, w, allWorkers, seq, false, regRes);

    // Avoid duplicating A/c, IFSC & Bank rows since they are already shown in the member card above.
    var hasPhotos = (d.photos || []).length > 0;
    if (!a) {
      var sNo = sec('Bank account' + (w.name ? ' · ' + w.name : ''), 'bank');
      var noAcc = el('div', null, 'jcd-noacc');
      noAcc.appendChild(tag('No account', 'bad'));
      noAcc.appendChild(el('span', 'No account in the data.', 'muted'));
      sNo.appendChild(noAcc);
    } else if (a.is_joint || a.source || a.updated_at || hasPhotos || a.is_joint_manual || typeof a.is_joint_manual === 'boolean') {
      var s = sec('Account details' + (w.name ? ' · ' + w.name : ''), 'bank');
      if (a.is_joint) {
        var jRow = el('div', null, 'jcd-jbox');
        jRow.appendChild(tag('Joint account', 'bad'));
        var others = Array.isArray(a.joint_others) ? a.joint_others : [];
        if (others.length) {
          var oSpan = el('span', 'Same A/c on: ');
          others.forEach(function (o, idx) {
            if (idx > 0) oSpan.appendChild(document.createTextNode(', '));
            var ob = el('button', (o.name || 'Worker') + (o.applicant_no != null ? ' (App ' + o.applicant_no + ')' : ''), 'jcd-jlnk');
            ob.type = 'button';
            ob.addEventListener('click', function () { openDrawer(o.id, o.job_card_no); });
            oSpan.appendChild(ob);
          });
          jRow.appendChild(oSpan);
        } else if (a.joint_note) {
          jRow.appendChild(el('span', a.joint_note));
        }
        s.appendChild(jRow);
      }
      if (a.source || a.updated_at) {
        kv(s, 'From', (a.source || '') + (a.updated_at ? ' · ' + day(a.updated_at) : ''));
      }
      (d.photos || []).forEach(function (p) {
        kv(s, 'Account copy ' + day(p.at), p.status === 'done' ? 'Verified' : p.status === 'returned' ? 'Returned' + (p.reason ? ': ' + p.reason : '') : p.status,
           p.status === 'done' ? 'ok' : p.status === 'returned' ? 'bad' : 'warn');
      });

      var actBar = el('div', null, 'jcd-bact');
      var jBtn = el('button', a.is_joint_manual ? 'Unmark Joint' : 'Mark as Joint', 'jcd-jbtn' + (a.is_joint_manual ? ' on' : ''));
      jBtn.type = 'button';
      var jMsg = el('small', '', 'muted');
      jBtn.addEventListener('click', function () {
        var nextVal = !a.is_joint_manual;
        var note = null;
        if (nextVal) {
          var ans = window.prompt('Optional note for marking this account as Joint:', a.joint_note || '');
          if (ans === null) return;
          note = ans.trim() || null;
        }
        jBtn.disabled = true;
        jMsg.textContent = 'Saving…'; jMsg.className = 'muted';
        SB.rpc('admin_set_joint_account', {
          p_gp_id: gp(), p_worker_id: w.id, p_is_joint: nextVal, p_note: note
        }).then(function () {
          openDrawer(w.id, w.job_card_no);
        }, function (e) {
          jBtn.disabled = false;
          var em = ((e && e.code) || '') + ' ' + ((e && e.message) || '');
          jMsg.textContent = /admin_set_joint_account|PGRST202|Could not find/i.test(em)
            ? 'Run SQL v290 in Supabase first.'
            : ((e && (e.message || e.code)) || 'Could not update');
          jMsg.className = 'bad';
        });
      });
      actBar.appendChild(jBtn);
      actBar.appendChild(jMsg);
      s.appendChild(actBar);
    }

    s = sec('Demand lists' + (w.name ? ' · ' + w.name : ''), 'demand');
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
    dr.appendChild(el('div', 'Tap any member name above to view their Bank account & Demand lists.', 'muted wfoot'));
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
    t.appendChild(el('small', label)); t.appendChild(el('b', value || '—'));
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
        if (isMe) nm.appendChild(el('span', 'Viewing', 'stag'));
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
        if (wm.is_joint) stRow.appendChild(tag('Joint account', 'bad'));
        if (wm.keep_active) stRow.appendChild(tag('Kept active', 'info'));
        if (wm.photo_returned) stRow.appendChild(tag('A/c copy returned', 'bad'));
        if (wm.active_mark) stRow.appendChild(tag(wm.active_mark, 'bad'));
        mid.appendChild(stRow);
        appendBankStrip(mid, wm);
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

      // 1) Four tiles: Caste · Issued · Verified · Status
      var grid = el('div', null, 'jcd-grid');
      jcTile(grid, 'Caste', card.caste, card.caste ? 'info' : '');
      jcTile(grid, 'Issued', jcFmtDmy(card.issue_date));
      jcTile(grid, 'Verified', jcFmtDmy(card.verified_date), card.verified_date ? '' : 'warn');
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

        // Clickable member name to switch account / demand details below smoothly
        if (wm && wm.id && !isMe) {
          var nBtn = el('button', m.name, 'jcd-nbtn'); nBtn.type = 'button';
          nBtn.title = 'View Bank account & Demand lists for ' + m.name;
          nBtn.addEventListener('click', function () { openDrawer(wm.id, jcNo); });
          nm.appendChild(nBtn);
        } else {
          nm.appendChild(el('b', m.name));
        }
        if (headKey && mKey === headKey) nm.appendChild(el('span', 'Head', 'stag info'));
        if (isMe) nm.appendChild(el('span', 'Viewing', 'stag'));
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
          if (wm.is_joint) stRow.appendChild(tag('Joint account', 'bad'));
          if (wm.keep_active) stRow.appendChild(tag('Kept active', 'info'));
          if (wm.photo_returned) stRow.appendChild(tag('A/c copy returned', 'bad'));
          if (wm.active_mark) stRow.appendChild(tag(wm.active_mark, 'bad'));
        }
        if (m.disabled) stRow.appendChild(tag('Disabled', 'info'));
        if (m.minority) stRow.appendChild(tag('Minority', 'info'));
        if (stRow.childNodes.length) mid.appendChild(stRow);
        if (wm) appendBankStrip(mid, wm);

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
