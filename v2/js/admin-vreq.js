/* =====================================================================
   Admin panel — Phase E: Unified Viewer Update Requests (SQL v294).
   One list for Mobile & Account update requests submitted by Viewers:
   old value -> new value, optional passbook photo preview, Approve
   (Account -> K-Desk Bank Queue; Mobile -> K-Desk Mobile Push list)
   and Return (with mandatory reason).
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('tab-vreq') || !SB) return;

  var st = { status: 'pending', type: 'all', rows: [], seq: 0 };
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function gp() { return Number($('gGp').value) || null; }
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
  function setBadge(n) {
    var b = $('vrBadge');
    if (!b) return;
    b.textContent = n ? String(n) : '';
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

  function approve(r, btnGroup) {
    btnGroup.forEach(function (b) { b.disabled = true; });
    SB.rpc('admin_viewer_request_approve', { p_id: r.id }).then(function () {
      statusMsg(
        r.req_type === 'account'
          ? '✔ Approved account for ' + r.applicant_name + ' — queued for K-Desk Bank Update.'
          : '✔ Approved mobile for ' + r.applicant_name + ' — queued for K-Desk Mobile Push.',
        'ok'
      );
      if (r.req_type === 'account' && window.AdminBankQueue && typeof window.AdminBankQueue.reload === 'function') {
        window.AdminBankQueue.reload();
      }
      load();
    }, function (e) {
      btnGroup.forEach(function (b) { b.disabled = false; });
      statusMsg(friendlyErr(e), 'err');
      if (/ALREADY_REVIEWED/i.test((e && e.message) || '')) load();
    });
  }

  function returnReq(r, btnGroup) {
    var reason = window.prompt('Reason for returning this ' + r.req_type + ' request for ' + r.applicant_name + ':', '');
    if (reason === null) return;
    reason = reason.trim();
    if (!reason) { statusMsg('Please enter a reason to return this request.', 'err'); return; }
    btnGroup.forEach(function (b) { b.disabled = true; });
    SB.rpc('admin_viewer_request_return', { p_id: r.id, p_reason: reason }).then(function () {
      statusMsg('Returned ' + r.req_type + ' request for ' + r.applicant_name + '.', 'ok');
      load();
    }, function (e) {
      btnGroup.forEach(function (b) { b.disabled = false; });
      statusMsg(friendlyErr(e), 'err');
      if (/ALREADY_REVIEWED/i.test((e && e.message) || '')) load();
    });
  }

  function render() {
    var body = $('vrBody');
    if (!body) return;
    body.innerHTML = '';
    var list = (st.rows || []).filter(function (r) {
      return st.type === 'all' || r.req_type === st.type;
    });
    $('vrCount').textContent = list.length + ' request' + (list.length === 1 ? '' : 's') +
      (st.status === 'pending' ? ' pending' : ' (' + st.status + ')');

    if (!list.length) {
      var tr0 = el('tr'), td0 = el('td', 'No ' + (st.status === 'all' ? '' : st.status + ' ') + 'requests found.', 'muted');
      td0.colSpan = 6; tr0.appendChild(td0); body.appendChild(tr0);
      return;
    }

    list.forEach(function (r) {
      var tr = el('tr');

      // 1) Type
      var tdType = el('td'); tdType.setAttribute('data-label', 'Type');
      tdType.appendChild(el('span', r.req_type === 'account' ? '🏦 Account' : '📞 Mobile', 'stag ' + (r.req_type === 'account' ? 'info' : 'warn')));
      tr.appendChild(tdType);

      // 2) Worker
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
      tr.appendChild(tdW);

      // 3) Old value -> New value
      var tdChg = el('td'); tdChg.setAttribute('data-label', 'Change');
      if (r.req_type === 'account') {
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
      } else {
        var oldM = r.old_mobile_no ? (r.old_mobile_no + (r.old_mobile_belongs_to ? ' · ' + r.old_mobile_belongs_to : '')) : 'No mobile';
        var newM = (r.mobile_no || '—') + (r.mobile_belongs_to ? ' · ' + r.mobile_belongs_to : '');
        var lineM = el('div', null, 'vr-diff');
        lineM.appendChild(el('span', oldM, 'vr-old mono'));
        lineM.appendChild(el('span', ' → ', 'muted'));
        lineM.appendChild(el('b', newM, 'vr-new mono'));
        tdChg.appendChild(lineM);
      }
      tr.appendChild(tdChg);

      // 4) Requested by
      var tdBy = el('td'); tdBy.setAttribute('data-label', 'Requested');
      tdBy.appendChild(el('div', r.requested_by || 'Viewer'));
      tdBy.appendChild(el('div', fmtDate(r.requested_at), 'jc'));
      tr.appendChild(tdBy);

      // 5) Status
      var tdSt = el('td'); tdSt.setAttribute('data-label', 'Status');
      if (r.status === 'pending') tdSt.appendChild(el('span', 'Pending', 'stag warn'));
      else if (r.status === 'approved') {
        tdSt.appendChild(el('span', 'Approved', 'stag good'));
        if (r.reviewed_at) tdSt.appendChild(el('div', fmtDate(r.reviewed_at), 'jc'));
      } else {
        tdSt.appendChild(el('span', 'Returned', 'stag bad'));
        if (r.return_reason) tdSt.appendChild(el('div', r.return_reason, 'jc'));
      }
      tr.appendChild(tdSt);

      // 6) Actions
      var tdAct = el('td'); tdAct.setAttribute('data-label', '');
      if (r.status === 'pending') {
        var wrap = el('div', null, 'vr-acts');
        var bOk = el('button', 'Approve', 'btn-small btn-success'); bOk.type = 'button';
        var bRet = el('button', 'Return', 'btn-light btn-small'); bRet.type = 'button';
        var grp = [bOk, bRet];
        bOk.addEventListener('click', function () { approve(r, grp); });
        bRet.addEventListener('click', function () { returnReq(r, grp); });
        wrap.appendChild(bOk); wrap.appendChild(bRet);
        tdAct.appendChild(wrap);
      } else {
        tdAct.appendChild(el('span', r.reviewed_by || '—', 'muted'));
      }
      tr.appendChild(tdAct);

      body.appendChild(tr);
    });
  }

  function load(badgeOnly) {
    var g = gp(); if (!g) return;
    var my = ++st.seq;
    var qStatus = badgeOnly ? 'pending' : st.status;
    SB.rpc('admin_viewer_requests_list', { p_gp_id: g, p_status: qStatus }).then(function (res) {
      if (my !== st.seq) return;
      res = res || {};
      setBadge(Number(res.pending_count || 0));
      if ($('vrSetup')) $('vrSetup').textContent = '';
      if (!badgeOnly) {
        st.rows = Array.isArray(res.rows) ? res.rows : [];
        render();
      }
    }, function (e) {
      if (e && e.authLost || my !== st.seq) return;
      if (!badgeOnly) {
        st.rows = []; render();
        if ($('vrSetup')) $('vrSetup').textContent = '⚠ ' + friendlyErr(e);
      }
    });
  }

  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var mine = b.dataset.tab === 'vreq';
      $('tab-vreq').classList.toggle('hidden', !mine);
      if (mine) load(false);
    });
  });

  if ($('vrStatus')) $('vrStatus').addEventListener('change', function () { st.status = this.value || 'pending'; load(false); });
  if ($('vrType')) $('vrType').addEventListener('change', function () { st.type = this.value || 'all'; render(); });
  if ($('vrRefresh')) $('vrRefresh').addEventListener('click', function () { load(false); });
  if ($('gGp')) $('gGp').addEventListener('change', function () {
    var visible = !$('tab-vreq').classList.contains('hidden');
    load(!visible);
  });

  // Initial badge poll once GP selector is populated
  setTimeout(function () { if (gp()) load(true); }, 1200);
  window.AdminViewerRequests = { reload: function () { load(false); }, badge: function () { load(true); } };
})();
