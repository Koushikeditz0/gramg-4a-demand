/* =====================================================================
   Admin panel — Viewer Update Requests (SQL v294):
   • Account requests live inside "Account copy → ② Check বাকি" (#vrAccCard)
     and Approve directly into "③ K-Desk-এ বাকি" (Bank Queue).
   • Mobile requests live inside the dedicated "Mobile update" tab (#tab-vreq)
     (ready for future Supervisor app mobile updates too) and Approve directly
     into the existing K-Desk Mobile Push list.
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if ((!$('tab-vreq') && !$('vrAccCard')) || !SB) return;

  var stMob = { status: 'pending', rows: [], seq: 0 };
  var stAcc = { status: 'pending', rows: [], seq: 0 };

  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function mobGp() { return Number($('gGp') && $('gGp').value) || null; }
  function accGp() { return Number(($('phGp') && $('phGp').value) || ($('gGp') && $('gGp').value)) || null; }
  function fmtDate(s) {
    if (!s) return '—';
    var d = new Date(s);
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' +
           d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  }
  function vno(v) { return v == null ? '' : String(v).padStart(3, '0'); }
  function statusMsg(msg, kind) {
    var s = $('status'); if (!s) return;
    s.textContent = msg || '';
    s.className = 'status' + (msg ? ' show ' + (kind || 'info') : '');
    if (msg) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  function setMobBadge(n) {
    var b = $('vrBadge'); if (!b) return;
    b.textContent = n ? String(n) : '';
    b.classList.toggle('hidden', !n);
  }
  function setAccBadge(n) {
    var b = $('vrAccBadge'); if (!b) return;
    b.textContent = n ? ('+' + n + ' Viewer') : '';
    b.classList.toggle('hidden', !n);
  }
  function friendlyErr(e) {
    var c = (e && e.code) || '', m = (e && e.message) || '', h = (e && e.hint) || '';
    var all = c + ' ' + m;
    if (/admin_viewer_request|PGRST202|Could not find/i.test(all)) return 'Run SQL v294 in Supabase SQL Editor first.';
    if (/ACCOUNT_ALREADY_IN_USE/i.test(all)) return h || 'This account number is already used by another worker in this GP.';
    if (/ALREADY_REVIEWED/i.test(all)) return 'This request was already reviewed. Refreshing…';
    if (/NEED_REASON/i.test(all)) return h || 'Enter a reason for returning this request.';
    if (/MOBILE_IN_OTHER_JC/i.test(all)) return h || 'This mobile number is already assigned to another active Job Card.';
    return h || m || c || 'Something went wrong.';
  }

  function previewPhoto(path, btn) {
    if (!path || !SB.photos || !SB.photos.blob) return;
    var old = btn.textContent;
    btn.disabled = true; btn.textContent = 'Opening…';
    SB.photos.blob(path).then(function (blob) {
      btn.disabled = false; btn.textContent = old;
      var u = URL.createObjectURL(blob);
      var w = window.open(u, '_blank', 'noopener');
      if (!w) {
        var a = document.createElement('a'); a.href = u; a.target = '_blank'; a.rel = 'noopener'; a.click();
      }
      setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
    }, function (e) {
      btn.disabled = false; btn.textContent = old;
      statusMsg('Could not open photo: ' + friendlyErr(e), 'err');
    });
  }

  function approve(r, btnGroup, onDone) {
    btnGroup.forEach(function (b) { b.disabled = true; });
    SB.rpc('admin_viewer_request_approve', { p_id: r.id }).then(function () {
      statusMsg(
        r.req_type === 'account'
          ? '✔ Approved account for ' + r.applicant_name + ' — queued in ③ K-Desk-এ বাকি.'
          : '✔ Approved mobile for ' + r.applicant_name + ' — queued for K-Desk Mobile Push.',
        'ok'
      );
      if (r.req_type === 'account' && window.AdminBankQueue && typeof window.AdminBankQueue.reload === 'function') {
        window.AdminBankQueue.reload();
      }
      onDone();
    }, function (e) {
      btnGroup.forEach(function (b) { b.disabled = false; });
      statusMsg(friendlyErr(e), 'err');
      if (/ALREADY_REVIEWED/i.test((e && e.message) || '')) onDone();
    });
  }

  function returnReq(r, btnGroup, onDone) {
    var reason = window.prompt('Reason for returning this ' + r.req_type + ' request for ' + r.applicant_name + ':', '');
    if (reason === null) return;
    reason = reason.trim();
    if (!reason) { statusMsg('Please enter a reason to return this request.', 'err'); return; }
    btnGroup.forEach(function (b) { b.disabled = true; });
    SB.rpc('admin_viewer_request_return', { p_id: r.id, p_reason: reason }).then(function () {
      statusMsg('Returned ' + r.req_type + ' request for ' + r.applicant_name + '.', 'ok');
      onDone();
    }, function (e) {
      btnGroup.forEach(function (b) { b.disabled = false; });
      statusMsg(friendlyErr(e), 'err');
      if (/ALREADY_REVIEWED/i.test((e && e.message) || '')) onDone();
    });
  }

  function workerCell(r) {
    var tdW = el('td'); tdW.setAttribute('data-label', 'Worker');
    if (r.worker_id && window.AdminSearch && window.AdminSearch.openWorker) {
      var nb = el('button', r.applicant_name || 'Worker', 'jcd-nbtn'); nb.type = 'button';
      nb.addEventListener('click', function () { window.AdminSearch.openWorker(r.worker_id, r.job_card_no); });
      tdW.appendChild(nb);
    } else {
      tdW.appendChild(el('b', r.applicant_name || 'Worker'));
    }
    var subParts = [r.job_card_no, r.applicant_no != null ? 'App ' + r.applicant_no : '', r.village_no != null ? 'V-' + vno(r.village_no) : ''].filter(Boolean);
    tdW.appendChild(el('div', subParts.join(' · '), 'jc'));
    return tdW;
  }

  function metaCells(r, onDone) {
    var tdBy = el('td'); tdBy.setAttribute('data-label', 'Requested');
    tdBy.appendChild(el('div', r.requested_by || 'Viewer'));
    tdBy.appendChild(el('div', fmtDate(r.requested_at), 'jc'));

    var tdSt = el('td'); tdSt.setAttribute('data-label', 'Status');
    if (r.status === 'pending') tdSt.appendChild(el('span', 'Pending', 'stag warn'));
    else if (r.status === 'approved') {
      tdSt.appendChild(el('span', 'Approved', 'stag good'));
      if (r.reviewed_at) tdSt.appendChild(el('div', fmtDate(r.reviewed_at), 'jc'));
    } else {
      tdSt.appendChild(el('span', 'Returned', 'stag bad'));
      if (r.return_reason) tdSt.appendChild(el('div', r.return_reason, 'jc'));
    }

    var tdAct = el('td'); tdAct.setAttribute('data-label', '');
    if (r.status === 'pending') {
      var wrap = el('div', null, 'vr-acts');
      var bOk = el('button', 'Approve', 'btn-small btn-success'); bOk.type = 'button';
      var bRet = el('button', 'Return', 'btn-light btn-small'); bRet.type = 'button';
      var grp = [bOk, bRet];
      bOk.addEventListener('click', function () { approve(r, grp, onDone); });
      bRet.addEventListener('click', function () { returnReq(r, grp, onDone); });
      wrap.appendChild(bOk); wrap.appendChild(bRet);
      tdAct.appendChild(wrap);
    } else {
      tdAct.appendChild(el('span', r.reviewed_by || '—', 'muted'));
    }
    return [tdBy, tdSt, tdAct];
  }

  /* ---------------- 1) Mobile update tab (#tab-vreq) ---------------- */
  function renderMobile() {
    var body = $('vrBody'); if (!body) return;
    body.innerHTML = '';
    var list = (stMob.rows || []).filter(function (r) { return r.req_type === 'mobile'; });
    if ($('vrCount')) {
      $('vrCount').textContent = list.length + ' mobile request' + (list.length === 1 ? '' : 's') +
        (stMob.status === 'pending' ? ' pending' : ' (' + stMob.status + ')');
    }
    if (!list.length) {
      var tr0 = el('tr'), td0 = el('td', 'No ' + (stMob.status === 'all' ? '' : stMob.status + ' ') + 'mobile requests found.', 'muted');
      td0.colSpan = 5; tr0.appendChild(td0); body.appendChild(tr0);
      return;
    }
    list.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(workerCell(r));
      var tdChg = el('td'); tdChg.setAttribute('data-label', 'Mobile');
      var oldM = r.old_mobile_no ? (r.old_mobile_no + (r.old_mobile_belongs_to ? ' · ' + r.old_mobile_belongs_to : '')) : 'No mobile';
      var newM = (r.mobile_no || '—') + (r.mobile_belongs_to ? ' · ' + r.mobile_belongs_to : '');
      var lineM = el('div', null, 'vr-diff');
      lineM.appendChild(el('span', oldM, 'vr-old mono'));
      lineM.appendChild(el('span', ' → ', 'muted'));
      lineM.appendChild(el('b', newM, 'vr-new mono'));
      tdChg.appendChild(lineM);
      tr.appendChild(tdChg);
      metaCells(r, function () { loadMobile(false); loadMobQueue(); }).forEach(function (c) { tr.appendChild(c); });
      body.appendChild(tr);
    });
  }

  var mqSeq = 0;
  function loadMobQueue() {
    var body = $('vrMqBody'); if (!body) return;
    var g = mobGp(); if (!g) return;
    var my = ++mqSeq;
    SB.rpc('admin_kdesk_mobile_queue', { p_gp_id: g }).then(function (rows) {
      if (my !== mqSeq) return;
      rows = Array.isArray(rows) ? rows : [];
      if ($('vrMqCount')) $('vrMqCount').textContent = rows.length + ' waiting for K-Desk';
      body.innerHTML = '';
      if (!rows.length) {
        var tr0 = el('tr'), td0 = el('td', 'Nothing waiting for K-Desk mobile push.', 'muted');
        td0.colSpan = 5; tr0.appendChild(td0); body.appendChild(tr0);
        return;
      }
      rows.forEach(function (r) {
        var tr = el('tr');
        tr.appendChild(el('td', r.job_card_no || '', 'mono'));
        tr.appendChild(el('td', r.name || ''));
        tr.appendChild(el('td', (r.mobile_no || '') + (r.belongs_to ? ' · ' + r.belongs_to : ''), 'mono'));
        tr.appendChild(el('td', fmtDate(r.updated_at)));
        var tdA = el('td');
        var b = el('button', '🗑 Done', 'btn-light btn-small'); b.type = 'button';
        b.title = 'Remove from K-Desk queue (already updated on portal)';
        b.addEventListener('click', function () {
          b.disabled = true;
          SB.rpc('admin_kdesk_mobile_mark_done', { p_gp_id: g, p_ids: [r.id] }).then(function () {
            statusMsg('Removed ' + r.name + ' from K-Desk mobile queue.', 'ok');
            loadMobQueue();
          }, function (e) {
            b.disabled = false;
            statusMsg(friendlyErr(e), 'err');
          });
        });
        tdA.appendChild(b); tr.appendChild(tdA);
        body.appendChild(tr);
      });
    }, function (e) {
      if (e && e.authLost || my !== mqSeq) return;
      if ($('vrMqCount')) $('vrMqCount').textContent = '';
      body.innerHTML = '';
      var tr0 = el('tr'), td0 = el('td', /admin_kdesk_mobile_queue|PGRST202/i.test(((e && e.code) || '') + ' ' + ((e && e.message) || '')) ? 'Run SQL v297 in Supabase to see the K-Desk mobile queue.' : friendlyErr(e), 'muted');
      td0.colSpan = 5; tr0.appendChild(td0); body.appendChild(tr0);
    });
  }

  function loadMobile(badgeOnly) {
    var g = mobGp(); if (!g) return;
    var my = ++stMob.seq;
    var qStatus = badgeOnly ? 'pending' : stMob.status;
    SB.rpc('admin_viewer_requests_list', { p_gp_id: g, p_status: qStatus }).then(function (res) {
      if (my !== stMob.seq) return;
      var rows = Array.isArray(res && res.rows) ? res.rows : [];
      if (qStatus === 'pending') {
        setMobBadge(rows.filter(function (r) { return r.req_type === 'mobile'; }).length);
        setAccBadge(rows.filter(function (r) { return r.req_type === 'account'; }).length);
      }
      if ($('vrSetup')) $('vrSetup').textContent = '';
      if (!badgeOnly) {
        stMob.rows = rows;
        renderMobile();
      }
    }, function (e) {
      if (e && e.authLost || my !== stMob.seq) return;
      if (!badgeOnly) {
        stMob.rows = []; renderMobile();
        if ($('vrSetup')) $('vrSetup').textContent = '⚠ ' + friendlyErr(e);
      }
    });
  }

  /* ---------------- 2) Viewer Account requests inside Account copy → ② Check বাকি ---------------- */
  function renderAccount() {
    var card = $('vrAccCard'), body = $('vrAccBody');
    if (!card || !body) return;
    body.innerHTML = '';
    var list = (stAcc.rows || []).filter(function (r) { return r.req_type === 'account'; });
    var showCard = list.length > 0 || stAcc.status !== 'pending';
    card.classList.toggle('hidden', !showCard);
    if ($('vrAccCount')) {
      $('vrAccCount').textContent = list.length + ' account request' + (list.length === 1 ? '' : 's') +
        (stAcc.status === 'pending' ? ' pending' : ' (' + stAcc.status + ')');
    }
    if (!list.length) {
      var tr0 = el('tr'), td0 = el('td', 'No ' + (stAcc.status === 'all' ? '' : stAcc.status + ' ') + 'Viewer account requests.', 'muted');
      td0.colSpan = 5; tr0.appendChild(td0); body.appendChild(tr0);
      return;
    }
    list.forEach(function (r) {
      var tr = el('tr');
      tr.appendChild(workerCell(r));
      var tdChg = el('td'); tdChg.setAttribute('data-label', 'Account · IFSC');
      var oldTxt = r.old_account_no
        ? (r.old_account_no + (r.old_ifsc ? ' · ' + r.old_ifsc : ''))
        : 'No account';
      var newTxt = (r.account_no || '—') + (r.ifsc ? ' · ' + r.ifsc : '') + (r.bank_name ? ' (' + r.bank_name + ')' : '');
      var line1 = el('div', null, 'vr-diff');
      line1.appendChild(el('span', oldTxt, 'vr-old mono'));
      line1.appendChild(el('span', ' → ', 'muted'));
      line1.appendChild(el('b', newTxt, 'vr-new mono'));
      tdChg.appendChild(line1);
      if (r.photo_path) {
        var pBtn = el('button', '📷 View passbook photo', 'jcd-acc-btn'); pBtn.type = 'button';
        pBtn.style.marginTop = '4px';
        pBtn.addEventListener('click', function () { previewPhoto(r.photo_path, pBtn); });
        tdChg.appendChild(pBtn);
      } else {
        tdChg.appendChild(el('div', 'No photo attached', 'muted'));
      }
      tr.appendChild(tdChg);
      metaCells(r, function () { loadAccount(); }).forEach(function (c) { tr.appendChild(c); });
      body.appendChild(tr);
    });
  }

  function loadAccount() {
    var g = accGp(); if (!g) return;
    var my = ++stAcc.seq;
    SB.rpc('admin_viewer_requests_list', { p_gp_id: g, p_status: stAcc.status }).then(function (res) {
      if (my !== stAcc.seq) return;
      var rows = Array.isArray(res && res.rows) ? res.rows : [];
      if (stAcc.status === 'pending') {
        setAccBadge(rows.filter(function (r) { return r.req_type === 'account'; }).length);
      }
      if ($('vrAccSetup')) $('vrAccSetup').textContent = '';
      stAcc.rows = rows;
      renderAccount();
    }, function (e) {
      if (e && e.authLost || my !== stAcc.seq) return;
      stAcc.rows = []; renderAccount();
      if ($('vrAccSetup')) $('vrAccSetup').textContent = '⚠ ' + friendlyErr(e);
    });
  }

  /* ---------------- Wiring ---------------- */
  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var isMob = b.dataset.tab === 'vreq';
      if ($('tab-vreq')) $('tab-vreq').classList.toggle('hidden', !isMob);
      if (isMob) { loadMobile(false); loadMobQueue(); }
      if (b.dataset.tab === 'photos') loadAccount();
    });
  });

  if ($('vrStatus')) $('vrStatus').addEventListener('change', function () { stMob.status = this.value || 'pending'; loadMobile(false); });
  if ($('vrRefresh')) $('vrRefresh').addEventListener('click', function () { loadMobile(false); loadMobQueue(); });
  if ($('vrMqRefresh')) $('vrMqRefresh').addEventListener('click', loadMobQueue);
  if ($('vrAccStatus')) $('vrAccStatus').addEventListener('change', function () { stAcc.status = this.value || 'pending'; loadAccount(); });
  if ($('vrAccRefresh')) $('vrAccRefresh').addEventListener('click', loadAccount);
  if ($('phGp')) $('phGp').addEventListener('change', loadAccount);
  if ($('phRefresh')) $('phRefresh').addEventListener('click', loadAccount);
  if ($('gGp')) $('gGp').addEventListener('change', function () {
    var mobVis = $('tab-vreq') && !$('tab-vreq').classList.contains('hidden');
    loadMobile(!mobVis);
    if (mobVis) loadMobQueue();
    if ($('tab-photos') && !$('tab-photos').classList.contains('hidden')) loadAccount();
  });

  setTimeout(function () { if (mobGp()) loadMobile(true); }, 1200);
  window.AdminViewerRequests = {
    reload: function () { loadMobile(false); loadMobQueue(); loadAccount(); },
    reloadAccount: loadAccount,
    reloadMobQueue: loadMobQueue,
    badge: function () { loadMobile(true); }
  };
})();
