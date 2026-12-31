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

  var wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    var inp = $('jcQ'), btn = $('jcGo');
    if (inp) inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') search(inp.value); });
    if (btn) btn.addEventListener('click', function () { search(inp ? inp.value : ''); });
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
