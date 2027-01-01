// Job Card Register tab inside report.html (SQL v282).
// • Both Viewer & Admin: search by Job Card No. / Name / Mobile, view member status/dates/reasons,
//   and edit mobile_no + mobile_belongs_to (Self/Spouse/Relative/Others).
// • Admin ONLY: GP summary counts (cards, active/deleted, caste, mobile coverage) and Changes Log.
(function () {
  'use strict';
  var SB = window.GramgSB;
  var U = window.ReportUtils;
  if (!SB || !U) return;
  var $ = U.$, el = U.el, n = U.n, dmy = U.dmy, when = U.when;

  var RELATIONS = ['Self', 'Spouse', 'Relative', 'Others'];
  var ST = { gp: null, isAdmin: false, ctx: null, evType: 'all', lastQ: '' };

  function missing(e) {
    var s = ((e && e.code) || '') + ' ' + ((e && e.message) || '');
    return e && (e.status === 404 || /jc_register|PGRST202|Could not find/i.test(s));
  }
  function friendlyErr(e) {
    if (missing(e)) return 'Job Card Register SQL v282 has not been run yet in Supabase.';
    var c = (e && e.code) || '', m = (e && e.message) || '', h = (e && e.hint) || '';
    if (c === '23505' || /MOBILE_IN_OTHER_JC/i.test(m)) {
      return h || 'This mobile number is already assigned to another active Job Card.';
    }
    if (/INVALID_MOBILE/i.test(m)) return 'Enter a valid 10-digit mobile number (starting with 6–9).';
    if (/INVALID_RELATION/i.test(m)) return 'Select a valid Mobile No. Belongs to option.';
    if (/MEMBER_DELETED/i.test(m)) return 'Deleted members cannot have a mobile number.';
    if (c === '42501' || /NOT_AUTHORIZED/i.test(m)) return 'You are not allowed to access this GP.';
    return m || c || 'Something went wrong.';
  }

  function evLabel(t) {
    return {
      new_jc: 'New JC',
      add_applicant: 'Add Applicant',
      deleted_member: 'Deleted',
      restored_member: 'Restored',
      caste_changed: 'Caste Changed'
    }[t] || t;
  }
  function evCls(t) {
    if (t === 'new_jc' || t === 'restored_member') return 'tag done';
    if (t === 'deleted_member') return 'tag late';
    if (t === 'add_applicant') return 'tag today';
    return 'tag pba';
  }
  function srcLabel(s) {
    return s === 'admin' ? 'Admin' : s === 'viewer' ? 'Viewer' : s === 'mis' ? 'MIS' : '';
  }

  function renderAdminSummary(sum) {
    var box = $('jcAdminWrap');
    var sumEl = $('jcSummary');
    if (!box || !sumEl) return;
    sumEl.innerHTML = '';
    var tiles = [
      ['Job Cards', n(sum.cards), n(sum.cards_active) + ' active'],
      ['Active Members', n(sum.members_active), n(sum.members_deleted) + ' deleted'],
      ['With Mobile', n(sum.with_mobile), (sum.members_active ? Math.round((sum.with_mobile || 0) * 100 / sum.members_active) : 0) + '% covered'],
      ['Last Sync', sum.last_sync ? when(sum.last_sync) : 'Never', 'via K-Desk']
    ];
    var grid = el('div', null, 'jc-grid');
    tiles.forEach(function (t) {
      var c = el('div', null, 'jc-stat');
      c.appendChild(el('span', t[0]));
      c.appendChild(el('b', t[1]));
      c.appendChild(el('em', t[2]));
      grid.appendChild(c);
    });
    sumEl.appendChild(grid);

    var caste = sum.caste || {};
    var evs = sum.events || {};
    var row = el('div', null, 'jc-chips');
    Object.keys(caste).sort().forEach(function (k) {
      row.appendChild(el('span', k + ': ' + n(caste[k]), 'tag pba'));
    });
    if (evs.new_jc) row.appendChild(el('span', 'New JC: ' + n(evs.new_jc), 'tag done'));
    if (evs.add_applicant) row.appendChild(el('span', 'Add Applicant: ' + n(evs.add_applicant), 'tag today'));
    if (evs.deleted_member) row.appendChild(el('span', 'Deleted: ' + n(evs.deleted_member), 'tag late'));
    if (sum.pending_details) row.appendChild(el('span', n(sum.pending_details) + ' new from ABPS (needs details sync)', 'tag late'));
    if (sum.mobile_mis) row.appendChild(el('span', 'MIS mobiles: ' + n(sum.mobile_mis), 'tag pba'));
    if (sum.mobile_gramsetu) row.appendChild(el('span', 'Gram Setu edits: ' + n(sum.mobile_gramsetu), 'tag done'));
    if (sum.mobile_pending_push) row.appendChild(el('span', n(sum.mobile_pending_push) + ' pending push to MIS', 'tag today'));
    if (row.childNodes.length) sumEl.appendChild(row);
  }

  function loadAdminChanges() {
    var list = $('jcChanges');
    if (!list || !ST.isAdmin || !ST.gp) return;
    list.innerHTML = '';
    list.appendChild(el('div', 'Loading changes…', 'mut'));
    SB.rpc('admin_jc_register_changes', { p_gp_id: ST.gp, p_type: ST.evType, p_limit: 80 })
      .then(function (rows) {
        list.innerHTML = '';
        if (!rows || !rows.length) {
          list.appendChild(el('div', 'No changes recorded yet.', 'mut'));
          return;
        }
        rows.forEach(function (e) {
          var r = el('div', null, 'jc-ev');
          var top = el('div', null, 'jc-ev-top');
          top.appendChild(el('span', evLabel(e.event_type), evCls(e.event_type)));
          top.appendChild(el('b', e.job_card_no, 'mono'));
          top.appendChild(el('span', e.event_date ? dmy(e.event_date) : when(e.created_at), 'mut'));
          r.appendChild(top);
          var sub = [e.member_name, e.detail].filter(Boolean).join(' · ');
          if (sub) r.appendChild(el('div', sub, 'mut'));
          list.appendChild(r);
        });
      }, function (e) {
        list.innerHTML = '';
        list.appendChild(el('div', friendlyErr(e), 'mut'));
      });
  }

  function loadAdminPanel() {
    var wrap = $('jcAdminWrap');
    if (!wrap) return;
    if (!ST.isAdmin) {
      wrap.classList.add('hidden');
      var sumEl = $('jcSummary'), chEl = $('jcChanges');
      if (sumEl) sumEl.innerHTML = '';
      if (chEl) chEl.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    var seg = $('jcEvSeg');
    if (seg && !seg.childNodes.length) {
      [
        ['all', 'All'],
        ['new_jc', 'New JC'],
        ['add_applicant', 'Add Applicant'],
        ['deleted_member', 'Deleted'],
        ['caste_changed', 'Caste']
      ].forEach(function (p) {
        var b = el('button', p[1], p[0] === ST.evType ? 'on' : '');
        b.type = 'button';
        b.addEventListener('click', function () {
          ST.evType = p[0];
          Array.prototype.forEach.call(seg.children, function (x) { x.classList.remove('on'); });
          b.classList.add('on');
          loadAdminChanges();
        });
        seg.appendChild(b);
      });
    }
    SB.rpc('admin_jc_register_summary', { p_gp_id: ST.gp })
      .then(function (sum) {
        renderAdminSummary(sum || {});
        loadAdminChanges();
      }, function (e) {
        var sumEl = $('jcSummary');
        if (sumEl) { sumEl.innerHTML = ''; sumEl.appendChild(el('div', friendlyErr(e), 'mut')); }
      });
  }

  function saveMobile(member, mobInput, relSel, applyFamily, msgEl, btnList) {
    var raw = (mobInput.value || '').trim();
    var rel = relSel.value || '';
    if (raw && !/^[6-9]\d{9}$/.test(raw.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, ''))) {
      msgEl.textContent = 'Enter a valid 10-digit mobile number (starting with 6–9).';
      msgEl.className = 'jc-msg bad';
      return;
    }
    var rpc = ST.isAdmin ? 'admin_jc_set_mobile' : 'report_jc_set_mobile';
    btnList.forEach(function (b) { b.disabled = true; });
    msgEl.textContent = 'Saving…';
    msgEl.className = 'jc-msg mut';
    SB.rpc(rpc, {
      p_member_id: member.id,
      p_mobile: raw,
      p_apply_family: !!applyFamily,
      p_belongs_to: raw ? (rel || null) : null
    }).then(function (res) {
      btnList.forEach(function (b) { b.disabled = false; });
      msgEl.textContent = res && res.mobile_no
        ? ('Saved' + (applyFamily && res.rows > 1 ? ' for ' + res.rows + ' active members' : '') + (res.mobile_belongs_to ? ' · ' + res.mobile_belongs_to : '') + '.')
        : 'Cleared.';
      msgEl.className = 'jc-msg ok';
      if (ST.lastQ) search(ST.lastQ, true);
    }, function (e) {
      btnList.forEach(function (b) { b.disabled = false; });
      msgEl.textContent = friendlyErr(e);
      msgEl.className = 'jc-msg bad';
    });
  }

  function renderCards(cards) {
    var out = $('jcResults');
    if (!out) return;
    out.innerHTML = '';
    if (!cards || !cards.length) {
      out.appendChild(el('div', 'No matching Job Card found.', 'mut'));
      return;
    }
    cards.forEach(function (c) {
      var card = el('div', null, 'card jc-card');
      var hdr = el('div', null, 'jc-head');
      var left = el('div');
      var titleRow = el('div', null, 'jc-title');
      titleRow.appendChild(el('b', c.job_card_no, 'mono jc-no'));
      if (c.caste) titleRow.appendChild(el('span', c.caste, 'tag pba'));
      titleRow.appendChild(el('span', c.is_deleted ? 'Deleted' : 'Active', c.is_deleted ? 'tag late' : 'tag done'));
      left.appendChild(titleRow);
      var meta = [
        c.head_name ? 'Head: ' + c.head_name : '',
        c.issue_date ? 'Issued: ' + dmy(c.issue_date) : '',
        c.verified_date ? 'Verified: ' + dmy(c.verified_date) : ''
      ].filter(Boolean).join(' · ');
      if (meta) left.appendChild(el('div', meta, 'mut'));
      hdr.appendChild(left);
      card.appendChild(hdr);

      var activeCount = (c.members || []).filter(function (m) { return !m.is_deleted; }).length;
      (c.members || []).forEach(function (m) {
        var row = el('div', null, 'jc-mem' + (m.is_deleted ? ' is-del' : ''));
        var mTop = el('div', null, 'jc-mem-top');
        var mLeft = el('div');
        mLeft.appendChild(el('b', m.name));
        var badges = el('span', null, 'jc-badges');
        badges.appendChild(el('span', m.is_deleted ? 'Deleted' : 'Active', m.is_deleted ? 'tag late' : 'tag done'));
        if (m.entry_kind === 'new_jc') badges.appendChild(el('span', 'New JC', 'tag done'));
        else if (m.entry_kind === 'add_applicant') badges.appendChild(el('span', 'Add Applicant', 'tag today'));
        if (m.details_pending) badges.appendChild(el('span', 'Pending details', 'tag late'));
        if (m.disabled) badges.appendChild(el('span', 'Disabled', 'tag'));
        if (m.minority) badges.appendChild(el('span', 'Minority', 'tag'));
        if (m.mobile_src) badges.appendChild(el('span', srcLabel(m.mobile_src), 'tag pba'));
        mLeft.appendChild(badges);
        mTop.appendChild(mLeft);
        var info = [
          m.father_name ? 'C/o ' + m.father_name : '',
          [m.gender, m.age ? m.age + 'y' : ''].filter(Boolean).join(' / '),
          m.applied_date ? 'Applied: ' + dmy(m.applied_date) : ''
        ].filter(Boolean).join(' · ');
        if (info) row.appendChild(mTop), row.appendChild(el('div', info, 'mut'));
        else row.appendChild(mTop);

        if (m.is_deleted) {
          var delTxt = 'Deleted' + (m.deleted_date ? ' on ' + dmy(m.deleted_date) : '') + (m.deleted_reason ? ' · ' + m.deleted_reason : '');
          row.appendChild(el('div', delTxt, 'jc-del-note'));
        } else {
          var mobRow = el('div', null, 'jc-mob');
          var inp = document.createElement('input');
          inp.type = 'tel';
          inp.maxLength = 10;
          inp.placeholder = '10-digit mobile';
          inp.value = m.mobile_no || '';
          inp.setAttribute('aria-label', 'Mobile number for ' + m.name);

          var rel = document.createElement('select');
          rel.setAttribute('aria-label', 'Mobile No. Belongs to (with respect to Applicant)');
          var opt0 = document.createElement('option');
          opt0.value = '';
          opt0.textContent = 'Belongs to…';
          rel.appendChild(opt0);
          RELATIONS.forEach(function (v) {
            var o = document.createElement('option');
            o.value = v;
            o.textContent = v;
            if (m.mobile_belongs_to === v) o.selected = true;
            rel.appendChild(o);
          });

          var saveBtn = el('button', 'Save', 'btn pri sm');
          saveBtn.type = 'button';
          var famBtn = null;
          var btns = [saveBtn];
          mobRow.appendChild(inp);
          mobRow.appendChild(rel);
          mobRow.appendChild(saveBtn);
          if (activeCount > 1) {
            famBtn = el('button', 'Apply to family', 'btn sm');
            famBtn.type = 'button';
            btns.push(famBtn);
            mobRow.appendChild(famBtn);
          }
          var msg = el('div', '', 'jc-msg');
          saveBtn.addEventListener('click', function () { saveMobile(m, inp, rel, false, msg, btns); });
          if (famBtn) famBtn.addEventListener('click', function () { saveMobile(m, inp, rel, true, msg, btns); });
          row.appendChild(mobRow);
          row.appendChild(msg);
        }
        card.appendChild(row);
      });
      out.appendChild(card);
    });
  }

  function search(q, silent) {
    q = String(q || '').trim();
    var out = $('jcResults');
    if (!out) return;
    if (q.length < 2) {
      out.innerHTML = '';
      out.appendChild(el('div', 'Type at least 2 characters (Job Card No., applicant name, or mobile number).', 'mut'));
      return;
    }
    ST.lastQ = q;
    if (!silent) {
      out.innerHTML = '';
      out.appendChild(el('div', 'Searching…', 'mut'));
    }
    var rpc = ST.isAdmin ? 'admin_jc_register_lookup' : 'report_jc_register_lookup';
    var args = ST.isAdmin ? { p_gp_id: ST.gp, p_q: q } : { p_gp: ST.gp, p_q: q };
    SB.rpc(rpc, args).then(renderCards, function (e) {
      out.innerHTML = '';
      out.appendChild(el('div', friendlyErr(e), 'mut'));
    });
  }

  /* ---------------- Admin direct file upload (.html / .csv, parsed locally in browser) ---------------- */
  var JC_RE = /[A-Z]{2}-\d{2}-\d{3}-\d{3}-\d{3}\/\d+/i;
  function decodeHtml(s) {
    return String(s || '')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }
  function mapHeaderCols(hdr) {
    var idx = { head: -1, caste: -1, name: -1, father: -1, gender: -1, age: -1, applied: -1, jc: -1, issued: -1, remarks: -1, disabled: -1, minority: -1, verified: -1, mobile: -1, rel: -1 };
    hdr.forEach(function (label, c) {
      if (/head\s+of\s+household|^head$/i.test(label)) idx.head = c;
      else if (/\bcaste\b/i.test(label)) idx.caste = c;
      else if (/name\s+of\s+applicant|^applicant|^name$/i.test(label)) idx.name = c;
      else if (/father|husband/i.test(label)) idx.father = c;
      else if (/gender|^sex$/i.test(label)) idx.gender = c;
      else if (/^age$/i.test(label)) idx.age = c;
      else if (/receipt|request\s+for\s+registration|applied/i.test(label)) idx.applied = c;
      else if (/remark|reasons.*not\s+issued/i.test(label)) idx.remarks = c;
      else if (/job\s*card\s*(no|number)\b|^jc$/i.test(label)) idx.jc = c;
      else if (/issue\s*date/i.test(label)) idx.issued = c;
      else if (/disabled/i.test(label)) idx.disabled = c;
      else if (/minority/i.test(label)) idx.minority = c;
      else if (/verified/i.test(label)) idx.verified = c;
      else if (/belongs\s*to|relation/i.test(label)) idx.rel = c;
      else if (/mobile/i.test(label)) idx.mobile = c;
    });
    return (idx.jc >= 0 && idx.name >= 0) ? idx : null;
  }
  function buildRows(rawRows) {
    var rows = [], idx = null, lastJc = '', lastHead = '', lastCaste = '';
    for (var i = 0; i < rawRows.length; i++) {
      var cells = rawRows[i];
      if (!cells || cells.length < 6) continue;
      if (!idx) {
        idx = mapHeaderCols(cells);
        continue;
      }
      if (cells[0] === '1' && cells[1] === '2' && cells[2] === '3') continue;
      var jc = (cells[idx.jc] || '').trim();
      if (!jc || !JC_RE.test(jc)) continue;
      var rawName = (cells[idx.name] || '').trim();
      if (!rawName) continue;
      var head = idx.head >= 0 ? (cells[idx.head] || '').trim() : '';
      var caste = idx.caste >= 0 ? (cells[idx.caste] || '').trim() : '';
      if (jc.toUpperCase() === lastJc) {
        if (!head) head = lastHead; else lastHead = head;
        if (!caste) caste = lastCaste; else lastCaste = caste;
      } else {
        lastJc = jc.toUpperCase();
        lastHead = head;
        lastCaste = caste;
      }
      var remarks = idx.remarks >= 0 ? (cells[idx.remarks] || '').trim() : '';
      var del = /\*$/.test(rawName) || /^deleted\b/i.test(remarks);
      var delDate = '', delReason = '';
      var rm = /Deleted\s+w\.e\.f\.\s*(\d{1,2}\/\d{1,2}\/\d{4})(?:\s*;\s*Reason:\s*(.*))?/i.exec(remarks);
      if (rm) { del = true; delDate = rm[1] || ''; delReason = (rm[2] || '').trim(); }
      var o = {
        jc: jc,
        head: head.replace(/\*+$/, '').trim(),
        caste: caste.toUpperCase(),
        name: rawName.replace(/\*+$/, '').trim(),
        father: idx.father >= 0 ? (cells[idx.father] || '').trim() : '',
        gender: idx.gender >= 0 ? (cells[idx.gender] || '').trim().toUpperCase().slice(0, 1) : '',
        age: idx.age >= 0 ? (cells[idx.age] || '').trim() : '',
        applied: idx.applied >= 0 ? (cells[idx.applied] || '').trim() : '',
        issued: idx.issued >= 0 ? (cells[idx.issued] || '').trim() : '',
        remarks: remarks,
        deleted: del,
        del_date: delDate,
        del_reason: delReason,
        disabled: idx.disabled >= 0 ? (cells[idx.disabled] || '').trim() : '',
        minority: idx.minority >= 0 ? (cells[idx.minority] || '').trim() : '',
        verified: idx.verified >= 0 ? (cells[idx.verified] || '').trim() : ''
      };
      if (idx.mobile >= 0 && cells[idx.mobile]) o.mobile = cells[idx.mobile].trim();
      if (idx.rel >= 0 && cells[idx.rel]) o.mobile_belongs_to = cells[idx.rel].trim();
      rows.push(o);
    }
    return rows;
  }
  function parseHtmlRegister(text) {
    var raw = [], tdRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    var parts = text.split(/<tr\b[^>]*>/i);
    for (var i = 1; i < parts.length; i++) {
      var seg = parts[i];
      var end = seg.search(/<\/tr>/i);
      if (end < 0) continue;
      var inner = seg.slice(0, end);
      if (/<table\b/i.test(inner)) continue;
      var cells = [], cm;
      tdRe.lastIndex = 0;
      while ((cm = tdRe.exec(inner)) !== null) cells.push(decodeHtml(cm[1]));
      if (cells.length >= 6) raw.push(cells);
    }
    return buildRows(raw);
  }
  function parseCsvRegister(text) {
    var raw = [], row = [], cur = '', inQ = false;
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
        } else cur += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === ',') { row.push(cur.trim()); cur = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && text[i + 1] === '\n') i++;
          row.push(cur.trim()); cur = '';
          if (row.some(function (x) { return x !== ''; })) raw.push(row);
          row = [];
        } else cur += ch;
      }
    }
    if (cur !== '' || row.length) { row.push(cur.trim()); if (row.some(function (x) { return x !== ''; })) raw.push(row); }
    return buildRows(raw);
  }
  function newUuid() {
    try { if (crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (_e) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 3 | 8);
      return v.toString(16);
    });
  }
  var upBusy = false;
  function uploadRegisterFile(file) {
    if (!file || upBusy || !ST.isAdmin || !ST.gp) return;
    var msg = $('jcUpMsg');
    function say(t, cls) { if (msg) { msg.textContent = t; msg.className = 'jc-msg ' + (cls || 'mut'); } }
    upBusy = true;
    say('Reading ' + file.name + ' (' + (file.size / 1048576).toFixed(1) + ' MB)…', 'mut');
    file.text().then(function (text) {
      say('Parsing rows locally…', 'mut');
      var isCsv = /\.csv$/i.test(file.name);
      var rows = isCsv ? parseCsvRegister(text) : parseHtmlRegister(text);
      if (!rows.length) {
        upBusy = false;
        say('No valid Job Card rows found in this file. Check that it is the Registration Application Register (.html or .csv).', 'bad');
        return;
      }
      var CHUNK = 1000, runId = newUuid(), sent = 0;
      var tot = { cards: 0, members: 0, events: 0, baseline: false };
      function next(i) {
        if (i >= rows.length) {
          var doneFn = function () {
            upBusy = false;
            say('✓ Uploaded ' + n(tot.members) + ' members · ' + n(tot.cards) + ' new JC'
              + (tot.baseline ? ' (Baseline)' : ' · ' + n(tot.events) + ' changes') + '.', 'ok');
            loadAdminPanel();
          };
          if (tot.baseline) {
            say('Finishing baseline…', 'mut');
            SB.rpc('admin_jc_register_finish', { p_gp_id: ST.gp, p_run_id: runId }).then(doneFn, function (e) {
              upBusy = false;
              say('Uploaded all chunks, but could not mark baseline complete: ' + friendlyErr(e) + '. Retry finish after running SQL v289.', 'bad');
            });
          } else {
            doneFn();
          }
          return;
        }
        var part = rows.slice(i, i + CHUNK);
        say('Uploading ' + n(Math.min(i + part.length, rows.length)) + ' / ' + n(rows.length) + '…', 'mut');
        SB.rpc('admin_jc_register_sync', {
          p_gp_id: ST.gp,
          p_rows: part,
          p_run_id: runId,
          p_is_baseline: !!tot.baseline
        }).then(function (res) {
          res = res || {};
          tot.cards += Number(res.cards_added || 0);
          tot.members += Number(res.members_synced || 0);
          tot.events += Number(res.events || 0);
          if (res.baseline) tot.baseline = true;
          sent += part.length;
          next(sent);
        }, function (e) {
          upBusy = false;
          var s = ((e && e.code) || '') + ' ' + ((e && e.message) || '');
          say(/admin_jc_register_sync|PGRST202|Could not find/i.test(s)
            ? 'Run supabase/2026-12-31_jc_register_upload_v283.sql in Supabase SQL Editor first.'
            : ('Stopped at ' + n(sent) + '/' + n(rows.length) + ': ' + friendlyErr(e)), 'bad');
        });
      }
      next(0);
    }, function (e) {
      upBusy = false;
      say('Could not read file: ' + (e && e.message || e), 'bad');
    });
  }

  var wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    var inp = $('jcQ'), btn = $('jcGo'), fInp = $('jcFile');
    if (inp) inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') search(inp.value); });
    if (btn) btn.addEventListener('click', function () { search(inp ? inp.value : ''); });
    if (fInp) fInp.addEventListener('change', function () {
      var f = fInp.files && fInp.files[0];
      fInp.value = '';
      if (f) uploadRegisterFile(f);
    });
  }

  window.ReportJc = {
    show: function (ctx) {
      wire();
      var changedGp = ST.gp !== ctx.gp || ST.isAdmin !== !!ctx.isAdmin;
      ST.gp = ctx.gp;
      ST.isAdmin = !!ctx.isAdmin;
      ST.ctx = ctx;
      if (!ST.gp) return;
      loadAdminPanel();
      if (changedGp) {
        var inp = $('jcQ');
        if (inp && inp.value.trim().length >= 2) search(inp.value);
        else {
          var out = $('jcResults');
          if (out) { out.innerHTML = ''; out.appendChild(el('div', 'Search by Job Card No., applicant name, or 10-digit mobile number.', 'mut')); }
        }
      }
    },
    search: function (q) {
      wire();
      var inp = $('jcQ');
      if (inp) inp.value = q || '';
      search(q);
    }
  };
})();
