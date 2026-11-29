/* =====================================================================
   Admin panel — "🗂 Master data (Excel)" (SQL v241, admin_master_data).
   One row per worker with everything Gram Setu already stores. No Aadhaar
   numbers (never collected since v223) — only the Aadhaar STATUS flags.
   Admin only: the database refuses Report viewers / supervisors, and a GP
   Admin only reaches their own GP. Kept in its own file so admin.js stays as it is.
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('mdModal') || !SB) return;
  var XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
  var PAGE = 4000;

  var PH = { new: 'Waiting for check', done: 'Checked', returned: 'Returned to supervisor' };
  var PORTAL = { ok: 'Updated on portal', fail: 'Portal failed', removed: 'Removed from K-Desk queue' };
  var MK_REASON = { dead: 'Expired', migrant: 'Permanently Migrant', duplicate: 'Duplicate' };
  var MK_ST = { new: 'New', accepted: 'Accepted', sent_delete: 'Sent for delete', returned: 'Returned', deleted: 'Deleted' };
  var INACT = { portal_missing: 'Not on portal any more' };

  function msg(t, kind) { var m = $('mdMsg'); m.textContent = t || ''; m.style.color = kind === 'err' ? 'var(--gs-danger, #b91c1c)' : ''; }
  function yn(b) { return b == null ? '' : (b ? 'Yes' : 'No'); }
  function vno(v) { return v == null ? '' : String(v).padStart(3, '0'); }
  function day(s) { return s ? new Date(s).toLocaleDateString('en-GB') : ''; }
  function errText(e) {
    if (e && (e.status === 404 || /admin_master_data/.test(e.message || ''))) return 'Run supabase/2026-11-29_master_data_v241.sql in Supabase → SQL Editor first.';
    var map = { NOT_AUTHORIZED: 'Only an Admin can download master data.', NETWORK: 'Could not reach the server. Check the internet connection.' };
    return map[e && e.code] || (e && /NOT_AUTHORIZED/.test(e.message || '') && map.NOT_AUTHORIZED) || (e && e.message) || String(e);
  }
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve();
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = XLSX_URL; s.onload = function () { res(); };
      s.onerror = function () { rej(new Error('Could not load the Excel library. Check the internet.')); }; document.head.appendChild(s);
    });
  }
  function gpLabel() { var o = $('mdGp').selectedOptions[0]; return o ? o.textContent.replace(/\s*\(.*\)\s*$/, '') : 'GP'; }

  // GP list = the shared picker (already limited to a GP Admin's own GP)
  function copyGps() {
    var src = $('gGp') && $('gGp').options.length ? $('gGp') : $('phGp'), dst = $('mdGp');
    if (!src) return;
    dst.innerHTML = src.innerHTML; dst.disabled = src.disabled; dst.value = src.value;
  }
  // villages: from the eKYC summary (gives worker counts too); if it fails, "All villages" still works
  function loadVillages() {
    var sel = $('mdVillage'), gp = Number($('mdGp').value);
    sel.innerHTML = '<option value="">All villages</option>';
    if (!gp) return;
    SB.rpc('admin_ekyc_report', { p_gp_id: gp }, { retry: true }).then(function (rep) {
      if (Number($('mdGp').value) !== gp) return;
      (rep && rep.villages || []).forEach(function (v) {
        if (v.village_no == null) return;
        var o = document.createElement('option'); o.value = String(v.village_no);
        o.textContent = 'Village ' + vno(v.village_no) + ' (' + Number(v.workers || 0).toLocaleString('en-IN') + ' workers)';
        sel.appendChild(o);
      });
    }, function () { /* village picker is optional */ });
  }

  $('mdOpen').addEventListener('click', function () {
    copyGps(); msg(''); loadVillages();
    $('mdModal').classList.add('show');
  });
  $('mdClose').addEventListener('click', function () { $('mdModal').classList.remove('show'); });
  $('mdModal').addEventListener('click', function (e) { if (e.target === $('mdModal')) $('mdModal').classList.remove('show'); });
  $('mdGp').addEventListener('change', loadVillages);

  // all pages of one GP (worker id order)
  function fetchAll(gp, village) {
    var all = [];
    function page(after) {
      return SB.rpc('admin_master_data', { p_gp_id: gp, p_village: village, p_after: after, p_limit: PAGE }, { retry: true }).then(function (r) {
        all = all.concat((r && r.rows) || []);
        msg('Reading… ' + all.length.toLocaleString('en-IN') + ' workers');
        return r && r.next ? page(r.next) : all;
      });
    }
    return page(0);
  }

  // Pure: API rows -> sheet rows (also used by tests)
  var HEAD = ['SL', 'GP', 'Village No', 'Village Name', 'Household No', 'Job Card No', 'Applicant No', 'Applicant Name',
              'Worker Status', 'Removed Reason', 'Aadhaar Seeded', 'Aadhaar Authentication', 'eKYC', 'ABPS', 'eKYC + ABPS (can be picked)',
              'Account No', 'IFSC', 'Bank Name', 'Account Source', 'Account Updated',
              'Account Copy Check', 'Account Copy Portal', 'Account Copy Date',
              'Expired / Migrant Mark', 'Mark Status', 'Mark Date'];
  function buildRows(rows, gpName, withInactive) {
    var out = [HEAD], n = 0;
    rows.forEach(function (r) {
      if (!r.active && !withInactive) return;
      out.push([++n, gpName, vno(r.village_no), r.village_name || '', (r.household_no == null ? '' : String(r.household_no)) + (r.household_suffix || ''),
        r.job_card_no || '', r.applicant_no == null ? '' : String(r.applicant_no), r.applicant_name || '',
        r.active ? 'Active' : 'Removed', r.active ? '' : (INACT[r.inactive_reason] || r.inactive_reason || ''),
        yn(r.aadhaar_seeded), yn(r.authentication_done), yn(r.ekyc), yn(r.abps), yn(r.eligible),
        r.account_no ? String(r.account_no) : '', r.ifsc || '', r.bank_name || '', r.acc_source === 'portal' ? 'Portal' : (r.acc_source || ''), day(r.acc_updated),
        PH[r.photo_status] || r.photo_status || '', PORTAL[r.photo_portal] || r.photo_portal || '', day(r.photo_at),
        MK_REASON[r.mark_reason] || r.mark_reason || '', MK_ST[r.mark_status] || r.mark_status || '', day(r.mark_at)]);
    });
    return out;
  }
  function summary(aoa, gpName, villageText) {
    var d = aoa.slice(1), cnt = function (c, v) { return d.filter(function (r) { return r[c] === v; }).length; };
    var withAcc = d.filter(function (r) { return r[15]; }).length;
    return [['Gram Setu — Master data'], ['GP', gpName], ['Village', villageText], ['Downloaded', new Date().toLocaleString('en-GB')], [],
      ['Workers in file', d.length], ['Active', cnt(8, 'Active')], ['Removed from portal', cnt(8, 'Removed')],
      ['Aadhaar Seeded', cnt(10, 'Yes')], ['Aadhaar Authentication done', cnt(11, 'Yes')], ['eKYC done', cnt(12, 'Yes')], ['ABPS done', cnt(13, 'Yes')],
      ['eKYC + ABPS (can be picked)', cnt(14, 'Yes')], ['With bank account', withAcc], ['Without bank account', d.length - withAcc],
      ['Expired / Migrant marked', d.filter(function (r) { return r[23]; }).length], [],
      ['Note', 'Aadhaar numbers are not collected by Gram Setu, so only Aadhaar status columns are given.']];
  }

  $('mdGo').addEventListener('click', function () {
    var gp = Number($('mdGp').value); if (!gp) { msg('Pick a Gram Panchayat.', 'err'); return; }
    var vRaw = $('mdVillage').value, village = vRaw === '' ? null : Number(vRaw);
    var gpName = gpLabel(), withInactive = $('mdInactive').checked, btn = $('mdGo');
    btn.disabled = true; msg('Reading…');
    Promise.all([loadXlsx(), fetchAll(gp, village)]).then(function (res) {
      var aoa = buildRows(res[1], gpName, withInactive);
      if (aoa.length < 2) { msg('No workers found.', 'err'); return; }
      var wb = XLSX.utils.book_new(), ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [4, 16, 8, 16, 9, 26, 8, 28, 9, 18, 8, 11, 6, 6, 11, 20, 13, 26, 9, 11, 14, 15, 11, 16, 13, 11].map(function (w) { return { wch: w }; });
      ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: aoa.length - 1, c: HEAD.length - 1 } }) };
      ws['!freeze'] = { xSplit: 0, ySplit: 1 };
      XLSX.utils.book_append_sheet(wb, ws, 'Master data');
      var sm = XLSX.utils.aoa_to_sheet(summary(aoa, gpName, village == null ? 'All villages' : vno(village)));
      sm['!cols'] = [{ wch: 30 }, { wch: 40 }];
      XLSX.utils.book_append_sheet(wb, sm, 'Summary');
      XLSX.writeFile(wb, 'Master_data_' + gpName.replace(/[^A-Za-z0-9_-]+/g, '_') + (village == null ? '' : '_V' + vno(village)) + '_' + new Date().toISOString().slice(0, 10) + '.xlsx');
      msg('Downloaded ' + (aoa.length - 1).toLocaleString('en-IN') + ' workers. This file has bank account numbers — keep it safe.');
    }).catch(function (e) { if (!e || !e.authLost) msg(errText(e), 'err'); })
      .then(function () { btn.disabled = false; });
  });

  window.AdminMasterData = { buildRows: buildRows, HEAD: HEAD };
})();
