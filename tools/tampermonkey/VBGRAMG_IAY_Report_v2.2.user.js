// ==UserScript==
// @name         VB-G RAM G — IAY (State Scheme House) Phase Report
// @namespace    koushik.gp.tools.iay
// @version      2.2
// @description  Work-wise IAY phase report: beneficiary, mandays, every 15-day MR as Phase 1, 2, 3… (R4.2 + R6.12 + Employment Provided), with alerts and Excel. 1-day MRs are not counted as a phase. v2.0: a short MR joins the previous phase. v2.1: Wagelist No. read from muster rolls is saved, so Update is much faster. v2.2: an MR of more than 7 days is a phase (was 9+).
// @match        https://vbgramgrep.dord.gov.in/VBGRAMG/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      wbzybizfpdalpukfzefk.supabase.co
// @run-at       document-idle
// ==/UserScript==

(function () {   // own scope: safe next to other scripts
// ===== VB-G RAM G MR Consolidated Report — CORE (runs inside the portal) =====
const VBR = (() => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const num = s => parseFloat(String(s || '').replace(/[, ₹]/g, '')) || 0;
  const abs = (h, base) => new URL(h, base).href;
  const toDate = s => { const m = (s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
  const codeOf = p => { const m = clean(p).match(/\(([^()]*\/[^()]*)\)\s*$/); return m ? m[1].trim() : ''; };
  const nameOf = p => clean(p).replace(/\(([^()]*\/[^()]*)\)\s*$/, '').trim();

  async function getHtml(url, tries = 4) {
    let err;
    for (let i = 0; i < tries; i++) {
      try {
        const r = await fetch(url, { credentials: 'include' });
        if (r.ok) return await r.text();
        err = 'HTTP ' + r.status;
      } catch (e) { err = e.message; }
      await sleep(2000 * (i + 1));
    }
    throw new Error('Page failed to load (' + err + '): ' + url.slice(0, 90));
  }
  const getDoc = async u => new DOMParser().parseFromString(await getHtml(u), 'text/html');

  async function pool(items, n, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) { const k = i++; await fn(items[k], k); }
    }));
  }

  const headTable = (doc, txt) => [...doc.querySelectorAll('table')].find(t =>
    t.rows.length && [...t.rows[0].cells].some(c => clean(c.textContent).includes(txt)));

  // R4.2 drill-down lists (Issued / Filled / Zero / Wagelist / MR covered)
  function readList(doc, base) {
    const t = headTable(doc, 'Project Name'); if (!t) return [];
    const hdr = [...t.rows[0].cells].map(c => clean(c.textContent));
    const ix = n => hdr.findIndex(h => h.includes(n));
    const iP = ix('Project Name'), iMR = ix('E-MR'), iWL = ix('WageList No'), iDT = ix('DateFrom'), iGD = ix('Generated Date');
    const out = [];
    for (const r of [...t.rows].slice(1)) {
      const c = [...r.cells]; if (c.length < hdr.length) continue;
      const p = clean(c[iP].textContent); if (!p) continue;
      const a = iMR >= 0 ? c[iMR].querySelector('a') : null;
      out.push({
        code: codeOf(p), name: nameOf(p),
        mr: iMR >= 0 ? clean(c[iMR].textContent) : '',
        wl: iWL >= 0 ? clean(c[iWL].textContent) : '',
        dates: iDT >= 0 ? clean(c[iDT].textContent) : '',
        gen: iGD >= 0 ? clean(c[iGD].textContent) : '',
        link: a ? abs(a.getAttribute('href'), base) : ''
      });
    }
    return out;
  }

  // R4.4 e-MB detail (activity-wise) -> summed per MR
  function readEmb(doc) {
    const M = new Map();
    const t = headTable(doc, 'Work Code'); if (!t) return M;
    const hdr = [...t.rows[0].cells].map(c => clean(c.textContent).toLowerCase());
    const f = p => hdr.findIndex(p);
    const I = {
      code: f(h => h.startsWith('work code')), name: f(h => h.startsWith('work name')),
      mr: f(h => h.startsWith('muster roll')), dmr: f(h => h.startsWith('date of mr')),
      me: f(h => h.startsWith('measurement entry')), ve: f(h => h.startsWith('verification date')),
      sk: f(h => h.startsWith('skilled')), ssk: f(h => h.startsWith('semi-skilled')),
      usk: f(h => h.startsWith('unskilled')), mat: f(h => h.startsWith('material')),
      tot: f(h => h.startsWith('total cost'))
    };
    for (const r of [...t.rows].slice(1)) {
      const c = [...r.cells]; if (c.length < hdr.length) continue;
      const code = clean(c[I.code].textContent); if (!code.includes('/')) continue;
      const mr = clean(c[I.mr].textContent), k = code + '|' + mr;
      if (!M.has(k)) M.set(k, { code, mr, name: clean(c[I.name].textContent), dmr: '', me: '', ve: '', sk: 0, ssk: 0, usk: 0, mat: 0, tot: 0, acts: 0 });
      const o = M.get(k), g = i => i >= 0 ? clean(c[i].textContent) : '';
      o.dmr ||= g(I.dmr); o.me ||= g(I.me); o.ve ||= g(I.ve);
      o.sk += num(g(I.sk)); o.ssk += num(g(I.ssk)); o.usk += num(g(I.usk)); o.mat += num(g(I.mat)); o.tot += num(g(I.tot));
      if (g(I.me)) o.acts++;
    }
    return M;
  }

  // GP-wise links from the two block-level pages
  async function readBlock(r42Url, r44Url) {
    const gps = {};
    const COLS = { 2: 'uskIssued', 3: 'uskFilled', 5: 'uskZero', 7: 'sskIssued', 8: 'sskFilled', 9: 'sskZero', 11: 'wl', 12: 'wlMr' };
    const d42 = await getDoc(r42Url);
    let block = clean((d42.querySelector('#ContentPlaceHolder1_lbl_head') || {}).textContent);
    for (const r of d42.querySelectorAll('tr')) {
      const c = [...r.cells];
      if (c.length !== 13 || !/^\d+$/.test(clean(c[0].textContent)) || !/[A-Za-z]/.test(c[1].textContent)) continue;
      const gp = clean(c[1].textContent);
      gps[gp] = { gp, sl: +clean(c[0].textContent), links: {}, emb: '', count: {} };
      for (const k in COLS) {
        gps[gp].count[COLS[k]] = num(c[k].textContent);
        const a = c[k].querySelector('a'); if (a) gps[gp].links[COLS[k]] = abs(a.getAttribute('href'), r42Url);
      }
    }
    const blk = s => ((s || '').match(/Block\s*:\s*(.+)$/i) || [])[1]?.trim().toUpperCase() || '';
    const b42 = blk(block);
    if (!b42) throw new Error('The saved R4.2 link is not a block-level page (no GP list). Open the block-level R4.2 page once and try again.');
    if (!Object.keys(gps).length) throw new Error('No GP found on the R4.2 page.');
    if (r44Url) {
      const d44 = await getDoc(r44Url);
      const b44 = blk(clean((d44.querySelector('#ContentPlaceHolder1_lbl_head') || {}).textContent));
      if (b44 !== b42) throw new Error(`The two reports belong to different blocks! R4.2 = ${b42 || '?'}, R4.4 = ${b44 || '?'}. Open the R4.2 and R4.4 (All, Month = ALL) pages of the SAME block once, then click Update again.`);
      let hit = 0;
      for (const a of d44.querySelectorAll('a[href*="MusterRolle_EMBStatus_dtl"]')) {
        const gp = clean(a.textContent);
        if (gps[gp]) { gps[gp].emb = abs(a.getAttribute('href'), r44Url); hit++; }
      }
      if (!hit) throw new Error('GP names in R4.4 do not match R4.2.');
    }
    return { block, gps: Object.values(gps).sort((a, b) => a.sl - b.sl) };
  }

  function stage(o, today) {
    const to = toDate((o.dates.split('--')[1]) || o.dates);
    o.days = to ? Math.round((today - to) / 864e5) : '';
    if (o.zero) return 'Zero Attendance';
    if (o.wlNo || o.wlDate) return 'Wagelist Generated';
    if (!o.filled && !o.meas) return (to && to >= today) ? 'MR Running' : 'MR Fill Pending';
    if (!o.meas) return 'e-MB Pending';
    if (!o.verif) return 'AE Verification Pending';
    return 'Wagelist Pending';
  }

  async function run({ r42Url, r44Url, only = null, log = console.log, wlCache = null }) {
    log('Reading block pages…');
    const { block, gps } = await readBlock(r42Url, r44Url);
    const list = gps.filter(g => !only || only.includes(g.gp));
    if (only && !list.length) throw new Error('Selected GP not found in the R4.2 page: ' + only.join(', '));
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const rows = [], check = [];
    let n = 0;
    for (const g of list) {
      n++; log(`(${n}/${list.length}) ${g.gp}: fetching reports…`);
      const lists = {};
      await pool(Object.entries(g.links), 4, async ([k, u]) => { lists[k] = readList(await getDoc(u), u); });
      const emb = g.emb ? readEmb(await getDoc(g.emb)) : new Map();
      const M = new Map();
      const get = (code, mr, name) => {
        const k = code + '|' + mr;
        if (!M.has(k)) M.set(k, { gp: g.gp, code, name: name || '', mr, type: '', dates: '', filled: false, zero: false, wlDate: '', wlNo: '', meas: '', verif: '', tot: 0, usk: 0, mat: 0, skl: 0 });
        const o = M.get(k); if (!o.name && name) o.name = name; return o;
      };
      for (const [k, t] of [['uskIssued', 'USK'], ['sskIssued', 'SSK']]) for (const x of lists[k] || []) { const o = get(x.code, x.mr, x.name); o.type ||= t; o.dates ||= x.dates; }
      for (const [k, t] of [['uskFilled', 'USK'], ['sskFilled', 'SSK']]) for (const x of lists[k] || []) { const o = get(x.code, x.mr, x.name); o.filled = true; o.type ||= t; o.dates ||= x.dates; }
      for (const [k, t] of [['uskZero', 'USK'], ['sskZero', 'SSK']]) for (const x of lists[k] || []) { const o = get(x.code, x.mr, x.name); o.zero = true; o.type ||= t; o.dates ||= x.dates; }
      for (const e of emb.values()) {
        const o = get(e.code, e.mr, e.name);
        o.meas = e.me; o.verif = e.ve; o.tot = e.tot; o.usk = e.usk; o.mat = e.mat; o.skl = e.sk + e.ssk;
        o.dates ||= e.dmr;
      }
      // Wagelist No.: match by project + date; if ambiguous, read it from the Muster Roll page
      const wlBy = new Map();
      for (const w of lists.wl || []) { const k = w.code + '|' + w.gen; if (!wlBy.has(k)) wlBy.set(k, new Set()); wlBy.get(k).add(w.wl); }
      const need = [];
      for (const x of lists.wlMr || []) {
        const o = get(x.code, x.mr, x.name);
        if (!o.wlDate.includes(x.gen)) o.wlDate = o.wlDate ? o.wlDate + ', ' + x.gen : x.gen;
        const c = [...(wlBy.get(x.code + '|' + x.gen) || [])];
        if (c.length === 1 && !o.wlNo.includes(c[0])) o.wlNo = o.wlNo ? o.wlNo + ', ' + c[0] : c[0];
        else if (c.length !== 1 && x.link) need.push([o, x.link]);
      }
      // Wagelist No. read from a muster roll never changes, so it is kept in wlCache (key: work|MR|WL dates)
      // and the muster roll is opened again only for MRs not seen before or with a new wagelist date.
      const wkey = o => o.code + '|' + o.mr + '|' + o.wlDate;
      const todo = need.filter(([o]) => { const v = wlCache && wlCache[wkey(o)]; if (v) { o.wlNo = v; return false; } return true; });
      if (need.length) log(`${g.gp}: Wagelist No. for ${need.length} MR(s) — ${need.length - todo.length} saved earlier, ${todo.length} to read from muster rolls…`);
      if (todo.length) {
        await pool(todo, 6, async ([o, u]) => {
          try {
            const d = await getDoc(u);
            const s = [...new Set((d.body.textContent.match(/\d{10}WL\d+/g) || []))];
            o.wlNo = s.join(', ') || o.wlNo;
            if (s.length && wlCache) wlCache[wkey(o)] = o.wlNo;
          } catch (e) { o.wlNo ||= '(not found)'; }
        });
      }
      const gr = [...M.values()].sort((a, b) => a.code.localeCompare(b.code) || (+a.mr - +b.mr));
      for (const o of gr) o.stage = stage(o, today);
      rows.push(...gr);
      check.push({
        gp: g.gp, portal: g.count,
        got: {
          uskIssued: (lists.uskIssued || []).length, uskFilled: (lists.uskFilled || []).length, uskZero: (lists.uskZero || []).length,
          sskIssued: (lists.sskIssued || []).length, wl: (lists.wl || []).length, wlMr: (lists.wlMr || []).length
        }
      });
    }
    log(`Done — ${rows.length} MRs.`);
    const at = new Date().toLocaleString('en-IN');
    const gpAt = {}; for (const g of list) gpAt[g.gp] = at;
    return { block, at, rows, check, order: gps.map(g => g.gp), gpAt, partial: !!only };
  }

  // ================= IAY: R6.12 Dynamic Report (work-wise mandays + beneficiary JCN) =================
  // Table header uses colspan (Wages/Material) → expand to one name per data column
  function parseR612(doc) {
    const t = [...doc.querySelectorAll('table')].find(x => x.rows.length > 2 && /Work Code/.test(x.rows[0].textContent) && /Mandays/.test(x.rows[0].textContent));
    if (!t) return null;
    const cols = [], sub = [...t.rows[1].cells].map(c => clean(c.textContent)); let si = 0;
    for (const c of t.rows[0].cells) { const n = +(c.getAttribute('colspan') || 1), h = clean(c.textContent); if (n === 1) cols.push(h); else for (let k = 0; k < n; k++) cols.push(h + ' [' + (sub[si++] || k) + ']'); }
    const ix = s => cols.findIndex(h => h.toLowerCase().startsWith(s));
    const I = { gp: ix('panchayat name'), st: ix('work status'), code: ix('work code'), wn: ix('work name'), fy: ix('work start fin'), tm: ix('total mandays'), cm: ix('mandays generated'), start: ix('work started'), done: ix('work physically'), jcn: ix('individual beneficiary jcn') };
    const by = {};
    for (const r of t.rows) {
      const c = [...r.cells]; if (c.length !== cols.length) continue;
      const code = clean(c[I.code].textContent); if (!code.includes('/')) continue;
      const g = clean(c[I.gp].textContent).toUpperCase(), v = i => i >= 0 ? clean(c[i].textContent) : '';
      (by[g] ||= {})[code] = { st: v(I.st), wn: v(I.wn), fy: v(I.fy), tm: num(v(I.tm)), cm: num(v(I.cm)), start: v(I.start), done: v(I.done), jcn: v(I.jcn) };
    }
    const upd = (doc.querySelector('[id$="Shedule_updated_date"]') || {}).textContent || '';
    return { by, upd: clean(upd).replace(/^.*?:\s*/, '') };
  }
  // Replays the page's own dropdown postbacks: District → Block → GP → Category(IF) → Work type → Submit
  async function readR612(formUrl, { dist, blk, gp }) {
    let d = await getDoc(formUrl);
    const sel = (doc, id) => doc.querySelector('select[id$="' + id + '"]');
    const pick = (s, text, re) => { const o = [...s.options]; return (o.find(x => clean(x.text).toUpperCase() === String(text || '').toUpperCase()) || (re && o.find(x => re.test(x.value + ' ' + x.text))) || {}).value; };
    async function post(doc, ch, target, extra) {
      const f = doc.querySelector('form'), o = {};
      for (const el of f.querySelectorAll('input[type=hidden],select')) { if (!el.name) continue; if (el.tagName === 'SELECT') { const s = el.querySelector('option[selected]') || el.options[0]; o[el.name] = s ? s.value : ''; } else o[el.name] = el.value; }
      Object.assign(o, ch, extra || {}); o.__EVENTTARGET = target || ''; o.__EVENTARGUMENT = '';
      const r = await fetch(abs(f.getAttribute('action') || formUrl, formUrl), { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
      if (!r.ok) throw new Error('R6.12 HTTP ' + r.status);
      return new DOMParser().parseFromString(await r.text(), 'text/html');
    }
    for (const [id, text, re] of [['ddl_dist', dist], ['ddl_blk', blk], ['ddl_pan', gp], ['Ddlworkcategory', 'Individual Assets', /^IF\b/]]) {
      const s = sel(d, id); if (!s) throw new Error('R6.12 page changed (' + id + ' not found)');
      const v = pick(s, text, re); if (!v) throw new Error('R6.12: "' + text + '" not found in ' + id);
      if ((s.querySelector('option[selected]') || {}).value === v) continue;
      d = await post(d, { [s.name]: v }, s.name);
    }
    const ps = sel(d, 'ddlprostatus'), ch = {};
    const v = [...ps.options].map(o => o.value).find(x => /State Scheme House for Individual-West Bengal/i.test(x)) || [...ps.options].map(o => o.value).find(x => /State Scheme House/i.test(x));
    if (!v) throw new Error('R6.12: "State Scheme House" work type not found');
    ch[ps.name] = v;
    for (const id of ['ddlFin_year', 'Ddlwork_status', 'ddlexpnana', 'ddlexpnest', 'filter']) { const s = sel(d, id); if (s && [...s.options].some(o => o.value === 'ALL')) ch[s.name] = 'ALL'; }
    const btn = d.querySelector('input[type=submit][id$="Button1"]');
    d = await post(d, ch, '', btn ? { [btn.name]: btn.value } : {});
    const res = parseR612(d); if (!res) throw new Error('R6.12 returned no table');
    return res;
  }
  // ================= IAY: Employment Provided ("Consolidate Report of Payment to Worker") =================
  function parseEmp(doc) {
    const t = [...doc.querySelectorAll('table')].find(x => x.rows.length && /Applicant Name/.test(x.rows[0].textContent)); if (!t) return null;
    const hdr = [...t.rows[0].cells].map(c => clean(c.textContent).toLowerCase()), ix = s => hdr.findIndex(h => h.startsWith(s));
    const I = { v: ix('village'), jc: ix('job card'), n: ix('applicant'), f: ix('father'), w: ix('work name'), d: ix('no of days'), a: ix('amount') };
    const works = {};
    for (const r of t.rows) {
      const c = [...r.cells]; if (c.length < hdr.length || !/^\d+$/.test(clean(c[0].textContent))) continue;
      const m = clean(c[I.w].textContent).match(/^\((\S+?)\)/); if (!m || !/\/IAY\//i.test(m[1])) continue;
      (works[m[1]] ||= []).push({ vill: clean(c[I.v].textContent), jc: clean(c[I.jc].textContent), name: clean(c[I.n].textContent), father: clean(c[I.f].textContent), days: num(c[I.d].textContent), amt: num(c[I.a].textContent) });
    }
    const L = id => clean((doc.querySelector('[id$="' + id + '"]') || {}).textContent);
    return { gp: L('Lbpanch').toUpperCase(), block: L('Lblblock').toUpperCase(), fy: L('Lblfinyear'), works };
  }
  async function readEmp(url) { return parseEmp(await getDoc(url)); }
  return { run, readBlock, readR612, parseR612, readEmp, parseEmp };
})();

// ===================== UI (Tampermonkey) =====================
(function () {
  'use strict';
  // Mobile browsers / userscript managers without GM_* → fall back to localStorage
  // Storage: Tampermonkey GM_* if available, otherwise this script's own localStorage keys ('iay_…')
  const _gm = typeof GM_setValue === 'function' && typeof GM_getValue === 'function';
  const gmGet = (k, d) => { if (_gm) return GM_getValue(k, d); try { const v = localStorage.getItem('iay_' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } };
  const gmSet = (k, v) => { if (_gm) return GM_setValue(k, v); localStorage.setItem('iay_' + k, JSON.stringify(v)); };
  const isMobile = () => window.matchMedia('(max-width: 760px)').matches;
  const DEF_R42 = 'https://vbgramgrep.dord.gov.in/VBGRAMG/state_html/emuster_wagelist_rpt.aspx?payload=mra54Uu8laNZI34hvKIE-5k_pP7-31RidT7GTSwxm5FexhzWpJwNSljk1nFferYIEf8WqSw4Y69WQXYK5BVpw8VgrYWJr7gURgRmgevWMYaYGGAbFun9s8-iSkLHsYCdSnxjhAFeYqwNXrJ6pd4Dt7DxZD-CzAvp8i1zU7O16I4TUVVCk2sEkPtOmxKTrk1At2WlCodZpjscMXEikGcntgh8iV0_2MA8Gt3C3Hm-AxkyPqSdrlVOezkkX7RLxoYztm8EAYF39mWGn-GOxfzO2w';
  const DEF_R44 = 'https://vbgramgrep.dord.gov.in/VBGRAMG/MusterRolle_EMBStatus.aspx?payload=9qDQUZsAUOG5iiARC7AliJth0w2VNI65QaU_Irysay8iLyB8s064fVzwaCEM2nnFdgg7IHFXTnbwlopZuuxt4qpxZ1fwphYX-Ww6G7uvBfYHlAuN_RB1tPxTpzzBTesGvBQ1qcuXFmSCC7QPAMHrtXWSv4lHuGHc-4LjbEm61I_nAnnB17M2VipwzI3oabgNrQsx-LpMzJfhzU734I0A4NDiFK8YpGdmFJDB86D2CBp5wz6uC_jflCMQwcTDJgXv4Kj2TclJAJJ_i5mArIINyu5VtnkIdQtlf6CPhXHpzA6le7H438pBZd46A0oVqyLxeV1yf2pfx7c61aCqbe8-xg';

  // Auto-save the link only when this is a BLOCK-level R4.2 / R4.4 page (one that lists the GPs)
  const p = location.pathname;
  const head = ((document.getElementById('ContentPlaceHolder1_lbl_head') || {}).textContent || '').replace(/\s+/g, ' ');
  const blockName = ((head.match(/Block\s*:\s*(.+)$/i) || [])[1] || '').trim().toUpperCase();
  if (blockName && /emuster_wagelist_rpt\.aspx$/i.test(p) && document.querySelector('a[href*="emuster_wage_rep1"]')) {
    gmSet('r42', location.href); gmSet('b42', blockName);
  }
  if (blockName && /MusterRolle_EMBStatus\.aspx$/i.test(p) && document.querySelector('a[href*="MusterRolle_EMBStatus_dtl"]')) {
    gmSet('r44', location.href); gmSet('b44', blockName);
  }
  const R42 = () => gmGet('r42', DEF_R42), R44 = () => gmGet('r44', DEF_R44);
  const MYGP = () => gmGet('myGP', 'PETLA');   // '' = whole block
  const DEF_R612 = 'https://vbgramgrep.dord.gov.in/VBGRAMG/dynamic_work_details.aspx?page=S&lflag=eng&state_name=WEST+BENGAL&state_code=32&fin_year=2026-2027&source=national&Digest=Om3Z2J84Nryldk761ZlDmg';
  const R612 = () => gmGet('r612url', DEF_R612);
  function saveR612(res, src) {      // merge GP-wise into storage
    for (const [g, works] of Object.entries(res.by)) gmSet('r612_' + g, JSON.stringify({ works, upd: res.upd, ts: Date.now(), src }));
    return Object.keys(res.by);
  }
  function saveEmp(e, url) { if (e && e.gp && Object.keys(e.works).length) { gmSet('emp_' + e.gp, JSON.stringify({ works: e.works, fy: e.fy, ts: Date.now() })); if (url) gmSet('empUrl_' + e.gp, url); return true; } return false; }
  const loadJ = k => { try { return JSON.parse(gmGet(k, 'null')); } catch (e) { return null; } };
  try {
    if (/dynamic_work_details\.aspx/i.test(p)) {
      const f = document.querySelector('form'); if (f && /Digest=/i.test(f.getAttribute('action') || '')) gmSet('r612url', new URL(f.getAttribute('action'), location.href).href);
      const r = VBR.parseR612(document); if (r && Object.keys(r.by).length) { const g = saveR612(r, 'page'); console.log('VBR: R6.12 saved for', g); }
    }
    if (/empprov\.aspx/i.test(p)) { const e = VBR.parseEmp(document); if (saveEmp(e, location.href)) console.log('VBR: beneficiary names saved for', e.gp); }
  } catch (e) { console.warn('VBR capture', e); }
  const B42 = () => gmGet('b42', 'DINHATA-I'), B44 = () => gmGet('b44', 'DINHATA-I');

  const COLS = ['S No.', 'GP', 'Project Name with code', 'E-MR No.', 'Type of MR (USK/SSK)', 'DateFrom--DateTo',
    'MR Filled or not', 'is MR has Zero Attendance',
    'Measurement Entry Date', 'Verification Date', 'Total Cost(₹)', 'Unskilled(₹)', 'Material(₹)', 'Wage list Generated Date', 'WageList No.',
    'Current Stage', 'Days since MR end', 'Work Category'];
  const cat = o => o.code.split('/').slice(1, -1).join('/');          // e.g. IF/IAY, DP/VB, LD/VB
  const isIAY = o => /\/IAY\//i.test(o.code);
  const toRow = (o, i) => [i + 1, o.gp, o.name + '(' + o.code + ')', isNaN(+o.mr) ? o.mr : +o.mr, o.type, o.dates,
    o.filled ? 'Yes' : 'No', o.zero ? 'Yes' : 'No',
    o.meas, o.verif, +o.tot.toFixed(2), +o.usk.toFixed(2), +o.mat.toFixed(2), o.wlDate, o.wlNo, o.stage, o.days, cat(o)];

  const IAY_ACT = ['🔴 Fill today', '⚠ Fill pending', '➕ Issue next MR', '⏳ MR running', '🕒 MR not started', '🆕 No MR yet', '✅ Target done'];
  const PH_COL = { 'WL Generated': '#9fdcb0', 'Filled': '#d4edda', 'Zero': '#e2e3e5', 'Running': '#d1ecf1', 'Not Started': '#f1f1f1', 'Fill Today': '#ff8f8f', 'Not Filled': '#ffc9c9' };
  const STAGES = ['Fill Today', 'MR Fill Pending', 'Ends Tomorrow', 'Wagelist Generated', 'Wagelist Pending', 'AE Verification Pending', 'e-MB Pending', 'Zero Attendance', 'MR Running'];
  const ALERT_STAGES = ['Fill Today', 'MR Fill Pending', 'Ends Tomorrow'];
  const COLORS = { 'Wagelist Generated': '#d4edda', 'Wagelist Pending': '#fff3cd', 'AE Verification Pending': '#ffe5b4', 'e-MB Pending': '#f8d7da', 'Zero Attendance': '#e2e3e5', 'MR Running': '#d1ecf1', 'MR Fill Pending': '#ffc9c9', 'Fill Today': '#ff8f8f' };
  const SCHEMES = { noiay: 'Without IAY', iay: 'Only IAY', all: 'All Schemes' };
  const fixStage = o => { if (o.stage === 'MR চলছে (Running)') o.stage = 'MR Running'; return o; };   // old cached data
  // ---------- Live stage: recalculated with TODAY's date every time (saved data may be from yesterday) ----------
  const endOf = o => { const p = String(o.dates || '').split('--'); const m = (p[1] || p[0] || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
  const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const notFilled = o => !o.filled && !o.zero && !o.meas && !o.wlDate && !o.wlNo;
  function liveStage(o) {
    const e = endOf(o), t = today0(); if (!e) return o;
    o.days = Math.round((t - e) / 864e5);
    if (notFilled(o)) o.stage = e > t ? 'MR Running' : (+e === +t ? 'Fill Today' : 'MR Fill Pending');
    return o;
  }
  const endsTomorrow = o => o.stage === 'MR Running' && Math.round((endOf(o) - today0()) / 864e5) === 1;
  const stageIs = (o, s) => s === 'Ends Tomorrow' ? endsTomorrow(o) : o.stage === s;
  const worked = o => o.filled || o.zero || o.meas || o.wlDate;
  const byScheme = (rows, sc) => rows.filter(o => sc === 'all' || (sc === 'iay' ? isIAY(o) : !isIAY(o)));

  function summary(rows) {
    const by = {};
    for (const o of rows) {
      const s = by[o.gp] ||= { gp: o.gp, at: (RES && RES.gpAt && RES.gpAt[o.gp]) || (RES && RES.at) || '', issued: 0, ftd: 0, fod: 0, filled: 0, zero: 0, emb: 0, ver: 0, wl: 0, embP: 0, verP: 0, wlP: 0, amt: 0, vamt: 0 };
      s.issued++; if (o.filled) s.filled++; if (o.zero) s.zero++; if (o.stage === 'Fill Today') s.ftd++; if (o.stage === 'MR Fill Pending') s.fod++;
      if (o.meas) { s.emb++; s.amt += o.tot; } if (o.verif) { s.ver++; s.vamt += o.tot; }
      if (o.wlNo || o.wlDate) s.wl++;
      if (o.stage === 'e-MB Pending') s.embP++; if (o.stage === 'AE Verification Pending') s.verP++; if (o.stage === 'Wagelist Pending') s.wlP++;
    }
    return Object.values(by);
  }
  const SUMH = ['GP', 'Last Updated', 'Total MRs', '⚠ Fill Today', 'Fill Overdue', 'MR Filled', 'Zero Attendance', 'e-MB Done', 'AE Verified', 'Wagelist Generated', 'e-MB Pending', 'Verification Pending', 'Wagelist Pending', 'e-MB Total (₹)', 'Verified (₹)'];
  const sumRow = s => [s.gp, s.at || '', s.issued, s.ftd, s.fod, s.filled, s.zero, s.emb, s.ver, s.wl, s.embP, s.verP, s.wlP, Math.round(s.amt), Math.round(s.vamt)];
  // ---------- Sorting (click a column heading) ----------
  const SORT = { mr: { col: -1, dir: 1 }, sum: { col: -1, dir: 1 }, iay: { col: -1, dir: 1 }, iays: { col: -1, dir: 1 } };
  const sortKey = v => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return v;
    const d = String(v).match(/^(\d{2})[\/-](\d{2})[\/-](\d{4})/);            // dd/mm/yyyy (first date of a range)
    if (d) return +(d[3] + d[2] + d[1]);
    const n = String(v).replace(/,/g, '');
    if (/^-?\d+(\.\d+)?$/.test(n)) return +n;
    return String(v).toLowerCase();
  };
  const cmp = (a, b, dir) => {
    const x = sortKey(a), y = sortKey(b);
    if (x === null && y === null) return 0; if (x === null) return 1; if (y === null) return -1;   // blanks always last
    if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
    return String(x).localeCompare(String(y), 'en', { numeric: true }) * dir;
  };
  const sortRows = (arr, getRow, st) => st.col < 0 ? arr : arr.map((o, i) => [o, i]).sort((a, b) => cmp(getRow(a[0], a[1])[st.col], getRow(b[0], b[1])[st.col], st.dir) || a[1] - b[1]).map(x => x[0]);
  const arrow = (st, i) => st.col === i ? (st.dir === 1 ? ' ▲' : ' ▼') : ' <span style="opacity:.35">⇅</span>';
  const thead = (heads, st, kind) => `<tr>${heads.map((h, i) => `<th ${kind === 'iays' ? 'class="wrap" ' : ''}data-sort="${kind}" data-col="${i}" style="cursor:pointer;user-select:none" title="Click to sort ascending / descending">${h}${arrow(st, i)}</th>`).join('')}</tr>`;
  const sortedMR = list => sortRows(list, (o, i) => toRow(o, i), SORT.mr);
  const sumTotal = sm => sm.reduce((a, s) => { for (const k in s) if (k !== 'gp' && k !== 'at') a[k] = (a[k] || 0) + s[k]; return a; }, { gp: 'TOTAL', at: '' });

  // ---------- Filters (one place, used by screen AND Excel) ----------
  const NUMCOLS = [10, 11, 12, 16];
  function filtered(res, f) {
    return byScheme(res.rows, f.sc).filter(o => (!f.gp || o.gp === f.gp) && (!f.stg || stageIs(o, f.stg)) && (!f.hide || ALERT_STAGES.includes(f.stg) || worked(o)) &&
      (!f.q || (o.mr + ' ' + o.code + ' ' + o.name + ' ' + o.wlNo).toLowerCase().includes(f.q)));
  }
  function mrTotal(list) {
    const t = { n: list.length, tot: 0, usk: 0, mat: 0, filled: 0, zero: 0, meas: 0, verif: 0, wl: 0 };
    for (const o of list) { t.tot += o.tot; t.usk += o.usk; t.mat += o.mat; if (o.filled) t.filled++; if (o.zero) t.zero++; if (o.meas) t.meas++; if (o.verif) t.verif++; if (o.wlNo || o.wlDate) t.wl++; }
    return t;
  }
  // TOTAL row laid out under the same 18 columns as COLS
  const totRow = t => ['TOTAL', '', t.n + ' MRs', '', '', '', t.filled + ' Yes', t.zero + ' Yes', t.meas + ' done', t.verif + ' done', +t.tot.toFixed(2), +t.usk.toFixed(2), +t.mat.toFixed(2), t.wl + ' WL', '', '', '', ''];
  const inr = v => (+v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const filterText = f => ['Scheme: ' + SCHEMES[f.sc], 'GP: ' + (f.gp || 'All GPs'), 'Stage: ' + (f.stg || 'All'), f.hide ? 'Worked MRs only' : 'All MRs', f.q ? 'Search: ' + f.q : ''].filter(Boolean).join('  |  ');

  // mode 'view' = exactly what is on screen; mode 'full' = every GP (scheme + worked filter kept), one sheet per GP
  async function needXlsx() {
    if (typeof XLSX !== 'undefined') return true;
    await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; s.onload = ok; s.onerror = no; document.head.appendChild(s); }).catch(() => {});
    if (typeof XLSX === 'undefined') { alert('Excel library could not load. Check internet and try again.'); return false; }
    return true;
  }
  async function exportXlsx(res, f, mode) {
    if (!(await needXlsx())) return;
    const ff = mode === 'full' ? { ...f, gp: '', stg: '', q: '' } : f;
    const rows = sortedMR(filtered(res, ff));
    if (!rows.length) return alert('No MRs match the current filters.');
    const wb = XLSX.utils.book_new();
    const sm = summary(rows);
    const ws0 = XLSX.utils.aoa_to_sheet([[res.block], [filterText(ff)], ['Last updated: ' + res.at], [], SUMH, ...sortRows(sm, sumRow, SORT.sum).map(sumRow), sumRow(sumTotal(sm))]);
    ws0['!cols'] = SUMH.map((h, i) => ({ wch: i === 0 ? 20 : i === 1 ? 22 : 14 }));
    XLSX.utils.book_append_sheet(wb, ws0, 'Summary');
    const mk = list => {
      const ws = XLSX.utils.aoa_to_sheet([COLS, ...list.map(toRow), totRow(mrTotal(list))]);
      ws['!cols'] = [6, 16, 60, 8, 8, 22, 9, 9, 12, 12, 12, 12, 12, 14, 22, 22, 8, 10].map(w => ({ wch: w }));
      ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: list.length, c: COLS.length - 1 } }) };   // TOTAL row stays outside the filter
      return ws;
    };
    const gps = [...new Set(rows.map(o => o.gp))];
    XLSX.utils.book_append_sheet(wb, mk(rows), gps.length === 1 ? gps[0].replace(/[\\\/?*\[\]:]/g, '').slice(0, 31) : 'All MR');
    if (gps.length > 1) for (const g of gps) XLSX.utils.book_append_sheet(wb, mk(rows.filter(o => o.gp === g)), g.replace(/[\\\/?*\[\]:]/g, '').slice(0, 31));
    const d = new Date(), ds = `${d.getDate()}-${d.getMonth() + 1}-${d.getFullYear()}`;
    const tag = [SCHEMES[ff.sc], ff.gp || (mode === 'full' ? 'Full' : 'AllGP'), ff.stg, ff.hide ? 'Worked' : ''].filter(Boolean).join('_').replace(/[^A-Za-z0-9_-]+/g, '_');
    XLSX.writeFile(wb, `MR_eMB_Wagelist_${tag}_${ds}.xlsx`);
  }

  // ---------- Panel ----------
  const css = `#iay-mode{display:none!important}
#iay-btn{position:fixed;right:18px;bottom:70px;z-index:99999;background:#7a3b00;color:#fff;border:0;border-radius:24px;padding:10px 16px;font:600 14px sans-serif;box-shadow:0 2px 8px #0004;cursor:pointer}
#iay-pan{position:fixed;inset:12px;z-index:99998;background:#fff;border-radius:10px;box-shadow:0 4px 30px #0006;display:none;flex-direction:column;font:13px sans-serif;color:#222;overflow:hidden}
#iay-top{flex:0 0 auto;position:relative;z-index:5;background:#fff;box-shadow:0 2px 6px #0002}
#iay-pan header{display:flex;gap:8px;align-items:center;padding:8px 14px;background:#224aaa;color:#fff;flex-wrap:wrap}
#iay-pan header b{font-size:15px;margin-right:auto}
#iay-pan button{background:#fff;color:#224aaa;border:1px solid #fff;border-radius:6px;padding:5px 10px;cursor:pointer;font-weight:600}
#iay-pan button:disabled{opacity:.6;cursor:wait}
#iay-pan .bar{display:flex;gap:8px;padding:6px 14px;flex-wrap:wrap;align-items:center;border-bottom:1px solid #ddd}
#iay-pan select,#iay-pan input[type=text]{padding:4px 6px;border:1px solid #aaa;border-radius:5px}
#iay-pan #iay-sc,#iay-pan #iay-gp{font-weight:bold;border:2px solid #224aaa}
#iay-cfg{font-size:12px;background:#f4f7ff}
#iay-alert{display:none;gap:6px;flex-wrap:wrap;align-items:center;padding:6px 14px;background:#fff0f0;border-bottom:2px solid #d00}
#iay-alert a{cursor:pointer;border-radius:6px;padding:3px 9px;font-weight:bold;text-decoration:none;font-size:12px}
#iay-alert .a1{background:#d00;color:#fff;animation:vbrblink 1.2s infinite}#iay-alert .a2{background:#f6a;color:#600}#iay-alert .a3{background:#ffe08a;color:#640}
#iay-alert .gp{background:#fff;border:1px solid #d00;color:#a00;font-weight:600}
@keyframes vbrblink{50%{opacity:.55}}
#iay-badge{background:#d00;color:#fff;border-radius:10px;padding:1px 7px;margin-left:6px;font-size:12px}
#iay-toast{position:fixed;top:150px;right:12px;z-index:100000;background:#fff;border:2px solid #d00;border-left:8px solid #d00;border-radius:8px;box-shadow:0 4px 18px #0005;padding:10px 14px;font:13px sans-serif;color:#222;max-width:380px}
#iay-toast button{margin:6px 6px 0 0;border:1px solid #224aaa;background:#224aaa;color:#fff;border-radius:5px;padding:4px 9px;cursor:pointer}
#iay-toast button.l{background:#fff;color:#224aaa}
@media (max-width:760px){
#iay-btn{right:10px;bottom:58px;padding:8px 12px;font-size:13px}
#iay-pan{inset:0;border-radius:0;font-size:12px}
#iay-pan header{padding:6px 8px;gap:5px}
#iay-pan header b{font-size:13px;width:100%}
#iay-pan header button{padding:5px 7px;font-size:12px}
#iay-pan header .t{display:none}
#iay-pan .bar{padding:5px 8px;gap:5px}
#iay-pan .bar select,#iay-pan .bar input[type=text]{max-width:46vw;font-size:12px}
#iay-pan.mini #iay-cfg,#iay-pan.mini .bar.flt,#iay-pan.mini #iay-tot,#iay-pan.mini #iay-log{display:none}
#iay-alert{padding:5px 8px}#iay-alert .gp{display:none}
#iay-body{padding:0 4px;-webkit-overflow-scrolling:touch;overscroll-behavior:contain}
#iay-body table{width:max-content;min-width:100%}
#iay-body th,#iay-body td{font-size:11px;padding:3px 4px}
#iay-body td{white-space:nowrap}
#iay-body td.pn{white-space:normal;min-width:220px;max-width:260px}
#iay-toast{top:auto;bottom:110px;left:8px;right:8px;max-width:none;padding:7px 10px;font-size:12px}
}
#iay-pan.mini #iay-cfg,#iay-pan.mini #iay-tot,#iay-pan.mini #iay-log{display:none}
#iay-pan.iay .m-mr,#iay-pan:not(.iay) .m-iay{display:none!important}
#iay-pan.iay header{background:#7a3b00}
#iay-body td.ph{border-left:2px solid #7a3b00}
#iay-body th.wrap{white-space:normal;min-width:90px;max-width:150px;vertical-align:bottom}
#iay-tot{display:flex;gap:6px;flex-wrap:wrap;padding:6px 14px;border-bottom:1px solid #ddd;background:#fafbff}
#iay-tot span{background:#eef2ff;border:1px solid #c9d4f5;border-radius:6px;padding:3px 8px;font-size:12px}
#iay-tot span b{font-size:13px}
#iay-log{padding:3px 14px;color:#555;font-size:12px;height:20px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;cursor:pointer;border-bottom:1px solid #eee}
#iay-log.open{height:auto;max-height:110px;overflow:auto;white-space:normal}
#iay-body{overflow:auto;flex:1 1 auto;min-height:0;padding:0 14px}
#iay-body table{border-collapse:separate;border-spacing:0;width:100%}
#iay-body th{position:sticky;top:0;z-index:3;background:#82b4ff;padding:5px;border:1px solid #bbb;font-size:12px;text-align:left}
#iay-body td{padding:4px 5px;border:1px solid #ddd;font-size:12px}
#iay-body td.n{text-align:right}
#iay-body tr.tot td{position:sticky;bottom:0;z-index:2;font-weight:bold;background:#dfe6ff;border-top:2px solid #224aaa}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  const btn = Object.assign(document.createElement('button'), { id: 'iay-btn', textContent: '🏠 IAY Report' });
  document.body.appendChild(btn);
  const pan = document.createElement('div'); pan.id = 'iay-pan';
  pan.innerHTML = `<div id="iay-top"><header><b>IAY (State Scheme House) Phase Report</b>
    <button id="iay-mode" title="Switch between the MR report and the IAY phase report">🏠 IAY<span class="t"> Phases</span></button><button id="iay-run">🔄 Update</button><button id="iay-xl" title="Downloads exactly the rows shown on screen, with TOTAL">⬇ Excel<span class="t"> (This view)</span></button><button id="iay-xlf" title="All GPs (Scheme and 'Worked only' filters kept), one sheet per GP, each with TOTAL">⬇ <span class="t">Excel (</span>Full<span class="t"> report)</span></button><button id="iay-reset" title="Reset links to DINHATA-I">↺<span class="t"> Reset to DINHATA-I</span></button><button id="iay-mini" title="Show / hide the options, totals and log above the table">☰ Options</button><button id="iay-close">✕</button></header>
    <div class="bar" id="iay-cfg"></div>
    <div class="bar flt">GP: <select id="iay-gp"><option value="">All GPs (Summary)</option></select>
    <span class="m-mr">Scheme: <select id="iay-sc">${Object.entries(SCHEMES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></span>
    <span class="m-mr">Stage: <select id="iay-st"><option value="">All</option>${STAGES.map(s => `<option>${s}</option>`).join('')}</select></span>
    <label class="m-mr"><input type="checkbox" id="iay-hide" checked> Show worked MRs only</label>
    <span class="m-iay">Show: <select id="iay-ist"><option value="">All works</option>${IAY_ACT.map(a => `<option>${a}</option>`).join('')}</select></span>
    <label title="While any portal tab is open, My GP (or the whole block if no My GP) is re-checked automatically"><input type="checkbox" id="iay-auto"> Auto-update every <select id="iay-automin"><option>30</option><option>60</option><option>120</option></select> min</label>
    Search: <input type="text" id="iay-q" placeholder="MR No / Work code / Name / Job card"></div>
    <div id="iay-alert"></div><div id="iay-tot"></div>
    <div id="iay-log" title="Click to expand / collapse the log"></div></div>
    <div id="iay-body"><p style="padding:20px">Select your GP and click “🔄 Update”. Then open the <b>Employment Provided</b> report of that GP once, so beneficiary names are saved.</p></div>`;
  document.body.appendChild(pan);
  const $ = id => pan.querySelector('#' + id);
  let RES = null;
  try { RES = JSON.parse(gmGet('lastRes', 'null')); if (RES) RES.rows.forEach(o => liveStage(fixStage(o))); } catch (e) { }
  $('iay-sc').value = gmGet('scheme', 'iay');
  const log = m => { $('iay-log').innerHTML = m + '<br>' + $('iay-log').innerHTML; };
  $('iay-log').onclick = () => $('iay-log').classList.toggle('open');
  const F = () => ({ sc: $('iay-sc').value, gp: $('iay-gp').value, stg: $('iay-st').value, hide: $('iay-hide').checked, q: $('iay-q').value.trim().toLowerCase() });
  const runLabel = () => { $('iay-run').textContent = '🔄 ' + (isMobile() ? '' : 'Update ') + ($('iay-gp').value || 'Whole Block'); };

  // ONE GP list: used both for viewing and for updating
  async function fillGP(forceReload) {
    const s = $('iay-gp'), keep = s.value;
    let names = RES ? (RES.order || [...new Set(RES.rows.map(o => o.gp))]) : [];
    const blockChanged = RES && !String(RES.block).toUpperCase().includes(B42());
    if (forceReload || !names.length || blockChanged || (RES && !RES.order)) {
      try { log('Loading GP list…'); names = (await VBR.readBlock(R42(), R44())).gps.map(g => g.gp); if (RES && !blockChanged) RES.order = names; log('GP list loaded (' + names.length + ' GPs).'); } catch (e) { log('❌ ' + e.message); }
    }
    s.length = 1; for (const g of names) s.add(new Option(g, g));
    if (!s.dataset.init) { s.dataset.init = 1; s.value = names.includes(MYGP()) ? MYGP() : ''; }   // first open → My GP
    else s.value = names.includes(keep) ? keep : '';
    fillMy(names); runLabel();
  }

  // ---------- ALERTS ----------
  function alertData() {
    if (!RES) return null;
    RES.rows.forEach(liveStage);
    const sc = gmGet('scheme', 'iay'), my = RES.rows.some(o => o.gp === MYGP()) ? MYGP() : '';
    const base = byScheme(RES.rows, sc).filter(o => !my || o.gp === my);
    const by = (pred) => { const m = {}; let n = 0; for (const o of base) if (pred(o)) { n++; m[o.gp] = (m[o.gp] || 0) + 1; } return { n, m }; };
    const ts = my ? [(RES.gpTs || {})[my] || 0] : Object.values(RES.gpTs || {}); const oldest = ts.length ? Math.min(...ts) : 0;
    return { my, sc, today: by(o => o.stage === 'Fill Today'), over: by(o => o.stage === 'MR Fill Pending'), tom: by(endsTomorrow), oldest };
  }
  const ago = ts => { if (!ts) return 'unknown'; const m = Math.round((Date.now() - ts) / 6e4); return m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' hr ago' : Math.round(m / 1440) + ' day(s) ago'; };
  function renderAlert() {
    const a = alertData(), box = $('iay-alert'); if (!a) return;
    const stale = !a.oldest || (Date.now() - a.oldest) > 2 * 3600e3 || new Date(a.oldest).toDateString() !== new Date().toDateString();
    if (!a.today.n && !a.over.n && !a.tom.n && !stale) { box.style.display = 'none'; return; }
    const gpChips = (m, stg) => Object.entries(m).map(([g, n]) => `<a class="gp" data-stg="${stg}" data-gp="${g}">${g}: ${n}</a>`).join('');
    box.innerHTML = `<b style="color:#d00">⚠ ALERT — ${a.my || 'Whole Block'} (${SCHEMES[a.sc]}):</b>` +
      (a.today.n ? `<a class="a1" data-stg="Fill Today" data-gp="">🔴 Fill TODAY: ${a.today.n} MR</a>${gpChips(a.today.m, 'Fill Today')}` : '<span style="color:#080">✅ Nothing to fill today</span>') +
      (a.over.n ? `<a class="a2" data-stg="MR Fill Pending" data-gp="">Overdue (not filled): ${a.over.n}</a>` : '') +
      (a.tom.n ? `<a class="a3" data-stg="Ends Tomorrow" data-gp="">🟡 Ends tomorrow: ${a.tom.n}</a>` : '') +
      `<span style="margin-left:auto;color:${stale ? '#d00' : '#666'};font-size:12px">${stale ? '⚠ ' : ''}Data checked ${ago(a.oldest)}${stale ? ' — click Update for latest' : ''}</span>`;
    box.style.display = 'flex';
    box.querySelectorAll('a[data-stg]').forEach(x => x.onclick = () => { $('iay-gp').value = x.dataset.gp; $('iay-st').value = x.dataset.stg; render(); });
  }
  function updateBadge() {
    const a = alertData(); let b = btn.querySelector('#iay-badge');
    if (a && a.today.n) { if (!b) { b = document.createElement('span'); b.id = 'iay-badge'; btn.appendChild(b); } b.textContent = '🔴 ' + a.today.n + ' fill today'; }
    else if (b) b.remove();
  }
  // pop-up on any portal page when MRs end today and are not filled (can be hidden for the rest of the day)
  function showToast() {
    const a = alertData(); if (!a || !a.today.n) return;
    const key = new Date().toDateString(); if (gmGet('toastOff', '') === key || !gmGet('popup', true)) return;
    document.getElementById('iay-toast')?.remove();
    const t = document.createElement('div'); t.id = 'iay-toast';
    t.innerHTML = `<b style="color:#d00;font-size:${isMobile() ? 13 : 14}px">⚠ ${a.today.n} MR end TODAY — fill them today</b><br>` +
      Object.entries(a.today.m).map(([g, n]) => `${g}: <b>${n}</b>`).join(', ') +
      `<br><small style="color:#666">${a.my || 'Whole Block'} · ${SCHEMES[a.sc]} · data checked ${ago(a.oldest)}</small><br>` +
      `<button id="iay-t-open">Show list</button><button class="l" id="iay-t-off">Hide today</button><button class="l" id="iay-t-x">✕</button>`;
    document.body.appendChild(t);
    t.querySelector('#iay-t-open').onclick = () => { t.remove(); btn.click(); $('iay-gp').value = a.my; $('iay-st').value = 'Fill Today'; render(); };
    t.querySelector('#iay-t-off').onclick = () => { gmSet('toastOff', key); t.remove(); };
    t.querySelector('#iay-t-x').onclick = () => t.remove();
    setTimeout(() => t.remove(), isMobile() ? 10000 : 30000);   // goes away by itself; badge on the button stays
  }

  // ================= IAY PHASE REPORT =================
  const MODE = () => 'iay';   // this script shows only the IAY phase report
  const TGT = () => 90;   // fixed target: 90 mandays per house
  const fmtD = d => d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}` : '';
  const startOf = o => { const m = String(o.dates || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
  const regNo = s => (String(s || '').match(/REG\.?\s*NO\.?\s*([A-Z0-9]+)/i) || [])[1] || '';
  // v1.9: an MR whose From and To date are the same day is not a phase (not shown, not counted, not sent to the Tracker)
  const oneDay = o => { const a = startOf(o), b = endOf(o); return !!(a && b && +a === +b); };
  // v2.0: phase number per MR. An MR of more than 7 days starts a new phase; a shorter one (2, 3, 6, 7 days…) is added to
  // the previous phase, so e.g. 9 + 3 days = one phase and 15 + 2 + 16 + 16 days = 3 phases.
  const PH_MIN = 8;   // more than 7 days (was 9 in v2.0–2.1)
  const spanOf = o => { const a = startOf(o), b = endOf(o); return a && b ? Math.round((b - a) / 864e5) + 1 : 16; };
  function phaseNos(sorted) {
    let p = 0, cur = 0;
    return sorted.map(o => { const d = spanOf(o); if (!p || (d >= PH_MIN && cur >= PH_MIN)) { p++; cur = 0; } cur += d; return p; });
  }
  // MRs of one phase → one phase cell (MR numbers joined with +, dates first start--last end, one status)
  function groupPh(ph) {
    const g = []; for (const x of ph) (g[x.p - 1] ||= []).push(x);
    return g.filter(Boolean).map(m => {
      const f = m[0], l = m[m.length - 1], open = m.find(x => !['Filled', 'WL Generated', 'Zero'].includes(x.s)), nz = m.filter(x => x.s !== 'Zero');
      const s = open ? open.s : !nz.length ? 'Zero' : nz.every(x => x.s === 'WL Generated') ? 'WL Generated' : 'Filled';
      return { mr: m.length > 1 ? m.map(x => x.mr).join(' + ') : f.mr, dates: String(f.dates).split('--')[0] + '--' + (String(l.dates).split('--')[1] || l.dates), s, end: m.reduce((a, x) => (x.end > a ? x.end : a), f.end), mrs: m };
    });
  }
  function phStatus(o) {
    if (o.zero) return 'Zero';
    if (o.wlDate || o.wlNo) return 'WL Generated';
    if (o.filled || o.meas) return 'Filled';
    const s0 = startOf(o); if (s0 && s0 > today0()) return 'Not Started';
    liveStage(o); return o.stage === 'Fill Today' ? 'Fill Today' : o.stage === 'MR Running' ? 'Running' : 'Not Filled';
  }
  function iayWorks(gp) {
    const meta = (loadJ('r612_' + gp) || {}).works || {}, emp = (loadJ('emp_' + gp) || {}).works || {};
    const W = {};
    for (const o of (RES ? RES.rows : [])) if (o.gp === gp && isIAY(o)) (W[o.code] ||= { code: o.code, wn: o.name, mrs: [] }).mrs.push(o);
    for (const c in meta) W[c] ||= { code: c, wn: meta[c].wn, mrs: [] };
    // Employment Provided is worker-based: it also lists this GP's job-card holders working on OTHER GPs' houses.
    // Keep only work codes of this GP (same panchayat code prefix as its R6.12 / R4.2 works).
    const pc = {}; for (const c of Object.keys(W)) { const x = c.split('/')[0]; pc[x] = (pc[x] || 0) + 1; }
    const gpCode = Object.keys(pc).sort((a, b) => pc[b] - pc[a])[0];
    for (const c in emp) if (!gpCode || c.split('/')[0] === gpCode) W[c] ||= { code: c, wn: '', mrs: [] };
    const t = TGT(), today = today0();
    return Object.values(W).map(w => {
      const m = meta[w.code] || {}, ws = emp[w.code] || [];
      const b = ws.find(x => x.jc && x.jc === m.jcn) || ws[0] || {};
      w.gp = gp; w.wn = w.wn || m.wn || ''; w.reg = regNo(w.wn);
      w.ben = b.name || ''; w.father = b.father || ''; w.vill = b.vill || ''; w.jc = m.jcn || b.jc || '';
      w.others = ws.filter(x => x !== b).map(x => x.name).join(', ');
      w.st = m.st || ''; w.start = m.start || '';
      w.days = Math.max(m.tm || 0, ws.reduce((s, x) => s + (x.days || 0), 0));
      w.rem = Math.max(0, t - w.days);
      const srt = w.mrs.filter(o => !oneDay(o)).sort((a, b) => (startOf(a) - startOf(b)) || (+a.mr - +b.mr)), pn = phaseNos(srt);
      w.ph = srt.map((o, i) => ({ mr: o.mr, dates: o.dates, s: phStatus(o), end: endOf(o), wl: o.wlNo || '', wd: o.wlDate || '', p: pn[i] }));   // one entry per MR
      w.phs = groupPh(w.ph);   // one entry per phase
      w.started = w.ph.filter(x => x.s !== 'Not Started').length;
      const wlp = w.ph.filter(x => x.wl || x.wd), done = w.ph.filter(x => x.s === 'Filled' || x.s === 'WL Generated').length;
      w.wlN = wlp.length; w.wlTxt = done ? `${wlp.length} of ${done}` : '';
      w.wlNo = [...new Set(wlp.flatMap(x => String(x.wl).split(/,\s*/)).filter(Boolean))].join(', ');
      w.wlDate = [...new Set(wlp.flatMap(x => String(x.wd).split(/,\s*/)).filter(Boolean))].join(', ');
      const last = w.ph.length ? w.ph.reduce((a, x) => (x.end > a ? x.end : a), w.ph[0].end) : null;
      w.lastEnd = last;
      const has = s => w.ph.find(x => x.s === s);
      if (w.days >= t) w.act = '✅ Target done';
      else if (has('Fill Today')) w.act = '🔴 Fill today';
      else if (has('Not Filled')) w.act = '⚠ Fill pending';
      else if (has('Running')) w.act = '⏳ MR running';
      else if (has('Not Started')) w.act = '🕒 MR not started';
      else if (!w.ph.length) w.act = '🆕 No MR yet';
      else w.act = '➕ Issue next MR';
      w.note = w.act === '⏳ MR running' ? 'till ' + fmtD(has('Running').end) : w.act === '🕒 MR not started' ? 'starts ' + w.ph.find(x => x.s === 'Not Started').dates.split('--')[0] : w.act === '➕ Issue next MR' && last ? 'from ' + fmtD(new Date(Math.max(+last + 864e5, +today))) : w.act === '⚠ Fill pending' ? 'MR ' + w.ph.filter(x => x.s === 'Not Filled').map(x => x.mr).join(', ') : '';
      return w;
    });
  }
  const IAY_FIX = ['S No.', 'GP', 'Work Code', 'Reg No.', 'Beneficiary Name', 'Job Card (JCN)', 'Village', 'Work Status', 'Mandays', 'MRs', 'Action', 'Note'];
  const IAY_END = ['Wagelist Generated', 'WageList No.', 'WL Date'];
  const iayHead = n => IAY_FIX.concat(...Array.from({ length: n }, (_, i) => [`P${i + 1} MR No`, `P${i + 1} Dates`, `P${i + 1} Status`]), IAY_END);
  const iayRow = (w, i, n) => [i + 1, w.gp, w.code, w.reg, w.ben + (w.others ? ' (+' + w.others + ')' : ''), w.jc, w.vill, w.st, w.days, w.ph.length, w.act, w.note]
    .concat(...Array.from({ length: n }, (_, k) => { const p = w.phs[k]; return p ? [isNaN(+p.mr) ? p.mr : +p.mr, p.dates, p.s] : ['', '', '']; }), [w.wlTxt, w.wlNo, w.wlDate]);
  function iayFiltered(gp) {
    const q = $('iay-q').value.trim().toLowerCase(), a = $('iay-ist').value;
    return iayWorks(gp).filter(w => (!a || w.act === a) && (!q || [w.code, w.reg, w.ben, w.others, w.jc, w.wlNo, w.vill, ...w.ph.map(p => p.mr)].join(' ').toLowerCase().includes(q)));
  }
  function iaySummary(list) {
    const s = { works: list.length, p1: 0, p2: 0, p3: 0, p4: 0, a1: 0, a2: 0, a3: 0, a4: 0, wl: 0, ns: 0, done: 0, today: 0, pend: 0, next: 0, run: 0, nomr: 0, days: 0, mrs: 0 };
    for (const w of list) { s.days += w.days; s.mrs += w.ph.length; s.wl += w.wlN; for (let k = 1; k <= 4; k++) if (w.phs.length >= k) s['p' + k]++; { let rem = w.days || 0; for (let k = 1; k <= 4 && k <= w.phs.length; k++) if (w.phs[k - 1].s === 'Filled' || w.phs[k - 1].s === 'WL Generated') { const a = Math.min(PD_MAX, rem); s['a' + k] += a; rem -= a; } } if (w.act === '✅ Target done') s.done++; if (w.act === '🔴 Fill today') s.today++; if (w.act === '⚠ Fill pending') s.pend++; if (w.act === '➕ Issue next MR') s.next++; if (w.act === '⏳ MR running') s.run++; if (w.act === '🕒 MR not started') s.ns++; if (w.act === '🆕 No MR yet') s.nomr++; }
    return s;
  }
  // Monitoring format (PBA = IAY / State Scheme House beneficiaries)
  const PD_MAX = 15;   // max person-days one 15-day MR can hold (used to split a work's real mandays MR by MR)
  const PD_PH1 = 14;   // expected person-days per beneficiary in the 1st phase
  const ORD = ['1st', '2nd', '3rd', '4th'];
  const MON_H = ['Panchayat', 'Total no of Work',
    'Total e-MR Generated (1st Phase)', '% of e-MR generation (1st Phase)', 'e-MR not Generated', 'Expected PD (1st Phase)', 'Actual PD (1st Phase)',
    ...ORD.slice(1).flatMap(o => [`e-MR Generated (${o} Phase)`, `% of e-MR generation (${o} Phase)`, `Expected PD (${o} Phase)`, `Actual PD (${o} Phase)`]),
    'Actual PD generated as on date', 'Remaining PD to be generated', 'Wagelist', 'R6.12', 'Name'];
  const PCT_COLS = MON_H.map((h, i) => h.startsWith('%') ? i : -1).filter(i => i >= 0);
  const pct = (a, b) => b ? Math.round(a / b * 10000) / 100 : 0;
  const monRow = (g, s, a, b) => {
    const pd = k => s['p' + k] * PD_PH1, exp = pd(1) + pd(2) + pd(3) + pd(4);
    return [g, s.works, s.p1, pct(s.p1, s.works), s.works - s.p1, pd(1), s.a1,
      ...[2, 3, 4].flatMap(k => [s['p' + k], pct(s['p' + k], s.p1), pd(k), s['a' + k]]),
      s.days, Math.max(0, exp - s.days), s.wl, a, b];
  };
  const monTotal = rows => {
    const t = { works: 0, p1: 0, p2: 0, p3: 0, p4: 0, a1: 0, a2: 0, a3: 0, a4: 0, days: 0, wl: 0 }; for (const [, s] of rows) for (const k in t) t[k] += s[k];
    const r = monRow('TOTAL', t, '', ''); r[MON_H.indexOf('Remaining PD to be generated')] = rows.reduce((x, [, s]) => x + monRow('', s)[MON_H.indexOf('Remaining PD to be generated')], 0); return r;
  };
  function iayBar(list, label) {
    const s = iaySummary(list), it = (k, v, a) => `<span ${a ? `data-act="${a}" style="cursor:pointer"` : ''}>${k}: <b>${inr(v)}</b></span>`;
    const gp = $('iay-gp').value, r = loadJ('r612_' + gp), e = loadJ('emp_' + gp);
    $('iay-tot').innerHTML = `<span style="background:#7a3b00;color:#fff">${label} — IAY</span>` + it('Works', s.works) + it('🔴 Fill today', s.today, '🔴 Fill today') + it('⚠ Fill pending', s.pend, '⚠ Fill pending') +
      it('➕ Issue next MR', s.next, '➕ Issue next MR') + it('⏳ Running', s.run, '⏳ MR running') + it('🕒 Not started', s.ns, '🕒 MR not started') + it('🆕 No MR yet', s.nomr, '🆕 No MR yet') + it('✅ ' + TGT() + ' days done', s.done, '✅ Target done') +
      it('Total mandays', s.days) + it('MRs issued', s.mrs) + it('Wagelist generated', s.wl) +
      (gp ? `<span style="background:none;border:0;color:#666">Mandays/JCN: R6.12 ${r ? 'as of ' + r.upd : '<b style="color:#d00">not loaded</b>'} · Names: ${e ? 'saved ' + ago(e.ts) : '<b style="color:#d00">open “Employment Provided” for ' + gp + ' once</b>'}</span>` : '');
    $('iay-tot').querySelectorAll('[data-act]').forEach(x => x.onclick = () => { $('iay-ist').value = x.dataset.act; render(); });
  }
  function renderIay() {
    const gp = $('iay-gp').value;
    if (!gp) {   // block view: one row per GP
      const order = (RES && RES.order) || [];
      const rows = order.map(g => { const l = iayWorks(g); return [g, iaySummary(l), !!loadJ('r612_' + g), !!loadJ('emp_' + g)]; }).filter(x => x[1].works);
      const H = MON_H;
      const rr = rows.map(([g, s, a, b]) => monRow(g, s, a ? '✅' : '—', b ? '✅' : '—'));
      const tot = monTotal(rows);
      const cell = (v, i) => PCT_COLS.includes(i) ? v.toFixed(2) + '%' : typeof v === 'number' ? inr(v) : v;
      iayBar(rows.flatMap(([g]) => iayWorks(g)), 'BLOCK');
      $('iay-body').innerHTML = `<table>${thead(H, SORT.iays, 'iays')}${sortRows(rr, x => x, SORT.iays).map(r => `<tr>${r.map((v, i) => `<td class="${i && i < MON_H.length - 2 ? 'n' : ''}">${i ? cell(v, i) : `<a href="#" data-gp="${v}">${v}</a>`}</td>`).join('')}</tr>`).join('')}` +
        (rows.length ? `<tr class="tot">${tot.map((v, i) => `<td class="${i && i < MON_H.length - 2 ? 'n' : ''}">${cell(v, i)}</td>`).join('')}</tr>` : '') + `</table>` +
        `<p style="color:#666;font-size:12px">Click a GP to see work-wise phases. GPs without data: select the GP and click Update.</p>`;
      $('iay-body').querySelectorAll('a[data-gp]').forEach(a => a.onclick = e => { e.preventDefault(); $('iay-gp').value = a.dataset.gp; render(); });
      return;
    }
    const list = iayFiltered(gp);
    iayBar(list, gp);
    if (!list.length) { $('iay-body').innerHTML = `<p style="padding:20px">No IAY works for <b>${gp}</b>${$('iay-ist').value || $('iay-q').value ? ' with this filter' : ''}. Click “🔄 Update ${gp}”.</p>`; return; }
    const n = Math.max(1, ...list.map(w => w.phs.length)), H = iayHead(n), NF = IAY_FIX.length;
    const all = sortRows(list, (w, i) => iayRow(w, i, n), SORT.iay), shown = all;   // every work, no row cap
    $('iay-body').innerHTML = `<table>${thead(H, SORT.iay, 'iay')}${shown.map((w, i) => `<tr>${iayRow(w, i, n).map((v, j) => {
      const k = j - NF, tail = j >= H.length - IAY_END.length, ph = k >= 0 && !tail ? w.phs[Math.floor(k / 3)] : null;
      const bg = ph ? PH_COL[ph.s] : j === 10 ? (w.act.startsWith('🔴') ? '#ff8f8f' : w.act.startsWith('⚠') ? '#ffc9c9' : w.act.startsWith('➕') ? '#fff3cd' : w.act.startsWith('✅') ? '#d4edda' : '') : '';
      const bg2 = tail && w.wlN ? '#9fdcb0' : bg;
      return `<td class="${[8, 9].includes(j) ? 'n' : ''}${(k >= 0 && k % 3 === 0 && !tail) || j === H.length - IAY_END.length ? ' ph' : ''}" ${bg2 ? `style="background:${bg2}"` : ''}>${v ?? ''}</td>`;
    }).join('')}</tr>`).join('')}` +
      `<tr class="tot">${H.map((h, j) => `<td class="${[8, 9].includes(j) ? 'n' : ''}">${j === 0 ? 'TOTAL' : j === H.length - 3 ? inr(list.reduce((s, w) => s + w.wlN, 0)) + ' WL' : j === 2 ? inr(list.length) + ' works' : j === 8 ? inr(list.reduce((s, w) => s + w.days, 0)) : j === 9 ? inr(list.reduce((s, w) => s + w.ph.length, 0)) : ''}</td>`).join('')}</tr></table>` +
      '';
  }
  async function exportIay(mode) {
    if (!(await needXlsx())) return;
    const gps = mode === 'full' || !$('iay-gp').value ? ((RES && RES.order) || []) : [$('iay-gp').value];
    const wb = XLSX.utils.book_new(); let any = 0;
    const sumRows = [];
    for (const g of gps) {
      const list = mode === 'full' || !$('iay-gp').value ? iayWorks(g) : iayFiltered(g); if (!list.length) continue; any++;
      const s = iaySummary(list); sumRows.push([g, s, loadJ('r612_' + g) ? 'Yes' : 'No', loadJ('emp_' + g) ? 'Yes' : 'No']);
      const n = Math.max(1, ...list.map(w => w.phs.length)), H = iayHead(n);
      const rows = sortRows(list, (w, i) => iayRow(w, i, n), SORT.iay).map((w, i) => iayRow(w, i, n));
      rows.push(H.map((h, j) => j === 0 ? 'TOTAL' : j === 2 ? list.length + ' works' : j === 8 ? s.days : j === 9 ? s.mrs : j === H.length - 3 ? list.reduce((t, w) => t + w.wlN, 0) + ' WL' : ''));
      const ws = XLSX.utils.aoa_to_sheet([H, ...rows]);
      ws['!cols'] = H.map((h, j) => ({ wch: j === 2 ? 28 : j === 4 ? 24 : /Dates/.test(h) ? 22 : j === 10 ? 18 : /WageList No|WL Date/.test(h) ? 24 : 12 }));
      ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length - 1, c: H.length - 1 } }) };
      XLSX.utils.book_append_sheet(wb, ws, g.replace(/[\\\/?*\[\]:]/g, '').slice(0, 31));
    }
    if (!any) return alert('No IAY data. Click Update first.');
    const mrows = sumRows.map(([g, s, a, b]) => monRow(g, s, a, b)); if (sumRows.length > 1) mrows.push(monTotal(sumRows));
    const ws0 = XLSX.utils.aoa_to_sheet([['PBA (State Scheme House) e-MR Monitoring — target ' + TGT() + ' days'], ['Generated: ' + new Date().toLocaleString('en-IN')], [], MON_H, ...mrows]);
    ws0['!cols'] = MON_H.map((h, i) => ({ wch: i ? 16 : 20 }));
    XLSX.utils.book_append_sheet(wb, ws0, 'Summary'); wb.SheetNames.unshift(wb.SheetNames.pop());
    const d = new Date(); XLSX.writeFile(wb, `IAY_Phase_Report_${gps.length === 1 ? gps[0] : 'Block'}_${d.getDate()}-${d.getMonth() + 1}-${d.getFullYear()}.xlsx`);
  }
  async function updateIay(gps) {
    const blk = (String(RES && RES.block).match(/Block\s*:\s*(.+)$/i) || [])[1] || B42(), dist = (String(RES && RES.block).match(/District\s*:\s*(.+?)\s+Block/i) || [])[1] || 'COOCHBEHAR';
    for (const g of gps) {
      try { log(`${g}: R6.12 (mandays, JCN)…`); const r = await VBR.readR612(R612(), { dist, blk: blk.trim(), gp: g }); saveR612(r, 'fetch'); log(`✅ ${g}: R6.12 ${Object.keys(r.by[g] || {}).length} works (portal data of ${r.upd}).`); }
      catch (e) { log('❌ ' + g + ' R6.12: ' + e.message + ' — open the R6.12 report page once and try again.'); }
      const eu = gmGet('empUrl_' + g, '');
      if (eu) {
        try { const e = await VBR.readEmp(eu); if (saveEmp(e)) log(`✅ ${g}: beneficiary names refreshed.`); else log(`ℹ ${g}: saved “Employment Provided” link did not return data — open that report for ${g} once to refresh names.`); }
        catch (e) { log('ℹ ' + g + ' names: ' + e.message); }
      } else if (!loadJ('emp_' + g)) log(`ℹ ${g}: beneficiary names missing — open the “Employment Provided” report for ${g} once (script saves names automatically).`);
    }
  }

  function totBar(list, isSummary) {
    const t = mrTotal(list);
    const it = (k, v) => `<span>${k}: <b>${v}</b></span>`;
    $('iay-tot').innerHTML = (isSummary ? '<span style="background:#224aaa;color:#fff">BLOCK TOTAL</span>' : `<span style="background:#224aaa;color:#fff">${$('iay-gp').value || 'All GPs'} TOTAL</span>`) +
      it('MRs', inr(t.n)) + it('MR Filled', inr(t.filled)) + it('Zero Att.', inr(t.zero)) + it('e-MB Done', inr(t.meas)) + it('AE Verified', inr(t.verif)) +
      it('Wagelist Generated', inr(t.wl)) + it('Total Cost ₹', inr(t.tot)) + it('Unskilled ₹', inr(t.usk)) + it('Material ₹', inr(t.mat)) +
      `<span style="background:none;border:0;color:#666">${RES.block} | Last updated: ${RES.at}</span>`;
  }

  function render() {
    runLabel();
    pan.classList.toggle('iay', MODE() === 'iay'); $('iay-mode').innerHTML = MODE() === 'iay' ? '📊 MR<span class="t"> Report</span>' : '🏠 IAY<span class="t"> Phases</span>';
    if (MODE() === 'iay') { if (RES) { RES.rows.forEach(liveStage); renderAlert(); } renderIay(); return; }
    if (!RES) return;
    RES.rows.forEach(liveStage); renderAlert();
    const f = F();
    if (f.gp && !RES.rows.some(o => o.gp === f.gp)) {
      $('iay-tot').innerHTML = ''; $('iay-body').innerHTML = `<p style="padding:20px">No data saved yet for <b>${f.gp}</b>. Click “🔄 Update ${f.gp}”.</p>`; return;
    }
    if (!f.gp && !f.stg && !f.q) {
      const base = byScheme(RES.rows, f.sc);
      totBar(base, true);
      const sm = summary(base);
      const tr = (s, cls) => `<tr class="${cls}">${sumRow(s).map((v, i) => `<td class="${i > 1 ? 'n' : ''}" ${i === 1 ? 'style="font-size:11px;color:#555"' : ''}>${i > 1 ? v.toLocaleString('en-IN') : i === 1 ? v : (cls ? v : `<a href="#" data-gp="${v}">${v}</a>`)}</td>`).join('')}</tr>`;
      $('iay-body').innerHTML = `<table>${thead(SUMH, SORT.sum, 'sum')}${sortRows(sm, sumRow, SORT.sum).map(s => tr(s, '')).join('')}${sm.length ? tr(sumTotal(sm), 'tot') : ''}</table><p style="color:#666;font-size:12px">Summary — ${SCHEMES[f.sc]}. Click a GP name to see its MRs.</p>`;
      $('iay-body').querySelectorAll('a[data-gp]').forEach(a => a.onclick = e => { e.preventDefault(); $('iay-gp').value = a.dataset.gp; render(); });
      return;
    }
    const list = filtered(RES, f);
    totBar(list, false);
    const all = sortedMR(list), shown = all.slice(0, 1500);
    $('iay-body').innerHTML = `<table>${thead(COLS, SORT.mr, 'mr')}${shown.map((o, i) => `<tr style="background:${COLORS[o.stage] || '#fff'}">${toRow(o, i).map((v, j) => `<td class="${NUMCOLS.includes(j) ? 'n' : j === 2 ? 'pn' : ''}">${v ?? ''}</td>`).join('')}</tr>`).join('')}` +
      `<tr class="tot">${totRow(mrTotal(list)).map((v, j) => `<td class="${NUMCOLS.includes(j) ? 'n' : ''}">${typeof v === 'number' ? inr(v) : v}</td>`).join('')}</tr></table>` +
      (all.length > 1500 ? `<p style="color:#a00">Showing first 1,500 of ${inr(all.length)} rows (TOTAL is for all ${inr(all.length)}). Excel has every row.</p>` : '');
  }
  $('iay-body').addEventListener('click', e => {
    const th = e.target.closest('th[data-sort]'); if (!th) return;
    const s = SORT[th.dataset.sort], c = +th.dataset.col;
    if (s.col === c) s.dir = -s.dir; else { s.col = c; s.dir = 1; }
    render();
  });
  $('iay-sc').onchange = () => { gmSet('scheme', $('iay-sc').value); render(); };
  ['iay-gp', 'iay-st', 'iay-hide', 'iay-ist'].forEach(id => $(id).onchange = render);
  $('iay-mode').onclick = () => { gmSet('mode', MODE() === 'iay' ? 'mr' : 'iay'); render(); }; $('iay-q').oninput = render;
  // ---------- v1.5: live sync to the IAY Tracker (gramg.koushiktech.co.in → Admin → IAY Tracker) ----------
  const TRK_URL = 'https://wbzybizfpdalpukfzefk.supabase.co/rest/v1/rpc/iay_sync_gp';
  const TRK_PUB = 'sb_publishable_fCY9paYMNTyepXdI7YRhkw_2u85P7bn';   // public key (same as the website)
  const TRK_KEY = () => gmGet('trkKey', '');
  const TRK_ON = () => gmGet('trkOn', true);
  const isoD = s => { const m = String(s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
  const gpPrefix = code => { const m = String(code || '').match(/^32(\d{2})(\d{3})(\d{3})/); return m ? `WB-${m[1]}-${m[2]}-${m[3]}` : ''; };
  function trkPost(body) {
    return new Promise((res, rej) => {
      const headers = { 'Content-Type': 'application/json', apikey: TRK_PUB }, data = JSON.stringify(body);
      const done = (status, text) => { let j = null; try { j = JSON.parse(text); } catch (e) {} if (status >= 200 && status < 300) res(j || {}); else rej(new Error((j && (j.message || j.hint)) || ('HTTP ' + status))); };
      if (typeof GM_xmlhttpRequest === 'function') GM_xmlhttpRequest({ method: 'POST', url: TRK_URL, headers, data, timeout: 120000,
        onload: r => done(r.status, r.responseText), onerror: () => rej(new Error('network')), ontimeout: () => rej(new Error('timeout')) });
      else fetch(TRK_URL, { method: 'POST', headers, body: data }).then(r => r.text().then(t => done(r.status, t)), () => rej(new Error('network')));
    });
  }
  function trkPayload(gp) {
    const list = iayWorks(gp), pc = {};
    for (const w of list) { const p = gpPrefix(w.code); if (p) pc[p] = (pc[p] || 0) + 1; }
    const prefix = Object.keys(pc).sort((a, b) => pc[b] - pc[a])[0] || '';
    const ws = list.filter(w => gpPrefix(w.code) === prefix);
    return {
      prefix,
      works: ws.map(w => ({ work_code: w.code, reg_no: w.reg || '', ben_name: (w.ben || '') + (w.others ? ' (+' + w.others + ')' : ''), jcn: w.jc || '',
        village: w.vill || '', work_status: w.st || '', mandays: String(w.days || 0), wl_info: w.wlTxt || '', wl_no: w.wlNo || '', wl_date: isoD(w.wlDate) })),
      mrs: ws.flatMap(w => w.ph.map((p, i) => { const d = String(p.dates || '').split('--'); return { work_code: w.code, mr_no: String(p.mr), seq: String(p.p || i + 1), start_date: isoD(d[0]), end_date: isoD(d[1] || d[0]), status: p.s }; }))
    };
  }
  async function syncTracker(gps) {
    const key = TRK_KEY(); if (!key || !TRK_ON()) return;
    let sent = 0, denied = 0;
    for (const g of gps) {
      const p = trkPayload(g); if (!p.prefix || !p.works.length) continue;
      try {
        const r = await trkPost({ p_key: key, p_jc_prefix: p.prefix, p_gp_name: g, p_works: p.works, p_mrs: p.mrs, p_source: 'Tampermonkey v2.2' });
        sent++; log(`📡 ${g}: IAY Tracker updated (${r.works} works, ${r.mrs} MR).`);
      } catch (e) {
        if (/BAD_KEY/.test(e.message)) { log('❌ IAY Tracker: sync key is not valid any more — make a new key in the Tracker and paste it here (📡 Tracker key).'); $('iay-log').classList.add('open'); break; }
        if (/NOT_AUTHORIZED/.test(e.message)) { denied++; continue; }
        log(`❌ ${g}: IAY Tracker sync failed — ${e.message}`);
      }
    }
    if (sent) { gmSet('trkLast', Date.now()); showCfg(); bindPop(); fillMy((RES && RES.order) || []); }
    if (denied) log(`ℹ IAY Tracker: ${denied} GP(s) skipped — this key can update only its own GP.`);
  }
  function trkCfgHtml() {
    const k = TRK_KEY(), last = gmGet('trkLast', 0);
    return ` &nbsp;|&nbsp; 📡 <b>IAY Tracker:</b> ${k ? `<label title="Send every Update to the IAY Tracker"><input type="checkbox" id="iay-trkon"> Live sync</label> ${last ? '· last ' + new Date(last).toLocaleString('en-IN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '· not sent yet'}` : '<span style="color:#c00">not connected</span>'} <a href="#" id="iay-trkkey">${k ? 'Change key' : 'Connect'}</a>`;
  }
  function bindTrk() {
    const on = $('iay-trkon'); if (on) { on.checked = TRK_ON(); on.onchange = () => { gmSet('trkOn', on.checked); log('📡 IAY Tracker live sync ' + (on.checked ? 'ON' : 'OFF') + '.'); }; }
    const a = $('iay-trkkey'); if (a) a.onclick = e => {
      e.preventDefault();
      const v = prompt('Paste the sync key from IAY Tracker → “Tampermonkey live sync” (starts with iay_).\nLeave empty to disconnect.', '');
      if (v === null) return;
      const k = v.trim();
      if (k && !/^iay_[0-9a-f]{48}$/.test(k)) return alert('This does not look like a sync key. Copy it again from the IAY Tracker.');
      gmSet('trkKey', k); log(k ? '📡 IAY Tracker connected. Every Update will now be sent automatically.' : '📡 IAY Tracker disconnected.');
      showCfg(); bindPop(); fillMy((RES && RES.order) || []);
      if (k && RES) syncTracker($('iay-gp').value ? [$('iay-gp').value] : (RES.order || []));
    };
  }

  function fillMy(names) {
    const s = $('iay-my'); if (!s) return;
    s.length = 0; s.add(new Option('— Whole Block —', ''));
    for (const g of new Set([...(names || []), MYGP()].filter(Boolean))) s.add(new Option(g, g));
    s.value = MYGP();
    s.onchange = () => { gmSet('myGP', s.value); $('iay-gp').value = s.value; log('⭐ My GP set to ' + (s.value || 'Whole Block') + '.'); render(); updateBadge(); };
  }
  function bindPop() { const c = $('iay-pop'); if (!c) return; c.checked = gmGet('popup', true); c.onchange = () => { gmSet('popup', c.checked); if (!c.checked) document.getElementById('iay-toast')?.remove(); log('Pop-up alert ' + (c.checked ? 'ON' : 'OFF') + ' (badge on the button always shows).'); }; }
  function showCfg() {
    const ok = B42() === B44();
    $('iay-cfg').innerHTML = `⭐ <b>My GP (default):</b> <select id="iay-my" title="Opens with this GP; alerts and auto-update use only this GP"></select> &nbsp; <label title="Show the red pop-up when a portal page opens"><input type="checkbox" id="iay-pop"> Pop-up alert</label> &nbsp;|&nbsp; Saved links → R4.2: <b>${B42()}</b> &nbsp;|&nbsp; R4.4: <b>${B44()}</b> &nbsp; ${ok ? '✅ Same block' : '<span style="color:#c00;font-weight:bold">⚠ Different blocks — open the R4.2 and R4.4 pages of the same block, or click “↺ Reset to DINHATA-I”</span>'}` + trkCfgHtml();
    bindTrk();
  }
  $('iay-reset').onclick = () => { gmSet('r42', DEF_R42); gmSet('r44', DEF_R44); gmSet('b42', 'DINHATA-I'); gmSet('b44', 'DINHATA-I'); showCfg(); bindPop(); fillGP(true); log('DINHATA-I links restored. Now click “🔄 Update”.'); };
  $('iay-auto').checked = gmGet('auto', false); $('iay-automin').value = String(gmGet('autoMin', 60));
  $('iay-auto').onchange = () => { gmSet('auto', $('iay-auto').checked); log($('iay-auto').checked ? 'Auto-update ON (keep one portal tab open).' : 'Auto-update OFF.'); };
  $('iay-automin').onchange = () => gmSet('autoMin', +$('iay-automin').value);
  setInterval(() => {
    if (!gmGet('auto', false) || $('iay-run').disabled) return;
    const a = alertData(), every = gmGet('autoMin', 60) * 6e4;
    if (a && a.oldest && Date.now() - a.oldest < every) return;
    if (Date.now() - gmGet('autoLock', 0) < 10 * 6e4) return;   // another portal tab is already updating
    gmSet('autoLock', Date.now());
    const keep = $('iay-gp').value; $('iay-gp').value = (a && a.my) || '';
    log('⏱ Auto-update started (' + ((a && a.my) || 'Whole Block') + ')…'); $('iay-run').click();
    const w = setInterval(() => { if (!$('iay-run').disabled) { clearInterval(w); $('iay-gp').value = keep; render(); showToast(); } }, 2000);
  }, 60e3);
  const miniLbl = () => { $('iay-mini').textContent = pan.classList.contains('mini') ? '☰ Options' : '▲ Hide options'; };
  if (!isMobile() && gmGet('mini', '1') === '1') pan.classList.add('mini');
  miniLbl();
  $('iay-mini').onclick = () => { pan.classList.toggle('mini'); if (!isMobile()) gmSet('mini', pan.classList.contains('mini') ? '1' : '0'); miniLbl(); };
  let lastY = 0;
  $('iay-body').addEventListener('scroll', () => {
    if (!isMobile()) return; const y = $('iay-body').scrollTop;
    if (y > lastY + 10 && y > 60) pan.classList.add('mini'); else if (y < 20) pan.classList.remove('mini');
    lastY = y; miniLbl();
  });
  window.addEventListener('resize', () => { if (pan.style.display === 'flex') render(); });
  updateBadge(); setTimeout(showToast, 800);
  btn.onclick = () => { document.getElementById('iay-toast')?.remove(); pan.style.display = 'flex'; btn.style.display = 'none'; showCfg(); bindPop(); fillGP(); render(); };
  $('iay-close').onclick = () => { pan.style.display = 'none'; btn.style.display = ''; };
  $('iay-xl').onclick = () => MODE() === 'iay' ? exportIay('view') : RES ? exportXlsx(RES, F(), 'view') : alert('Please click Update first.');
  $('iay-xlf').onclick = () => MODE() === 'iay' ? exportIay('full') : RES ? exportXlsx(RES, F(), 'full') : alert('Please click Update first.');
  $('iay-run').onclick = async () => {
    $('iay-run').disabled = true; $('iay-log').innerHTML = '';
    try {
      const one = $('iay-gp').value;
      // v2.1: Wagelist No. read from muster rolls is saved (it never changes) → later Updates open only new MRs
      let wlCache = {}; try { wlCache = JSON.parse(gmGet('wlCache', '{}')) || {}; } catch (e) { }
      if (Object.keys(wlCache).length > 80000) wlCache = {};   // keep the saved list from growing without end
      const NEW = await VBR.run({ r42Url: R42(), r44Url: R44(), only: one ? [one] : null, log, wlCache });
      gmSet('wlCache', JSON.stringify(wlCache));
      if (one && RES && RES.block === NEW.block) {
        // merge: replace only this GP's rows, keep the other GPs as they were
        const order = NEW.order;
        if (!RES.gpAt) { RES.gpAt = {}; for (const o of RES.rows) RES.gpAt[o.gp] = RES.at; }   // report saved by older version
        RES.rows = RES.rows.filter(o => o.gp !== one).concat(NEW.rows)
          .sort((a, b) => order.indexOf(a.gp) - order.indexOf(b.gp));
        RES.gpAt = Object.assign(RES.gpAt || {}, NEW.gpAt); RES.order = order; RES.gpTs = Object.assign(RES.gpTs || {}, { [one]: Date.now() });
        RES.at = NEW.at + ' (' + one + ' only)';
        log(`✅ ${one} updated (${NEW.rows.length} MRs). Other GPs kept from earlier update.`);
      } else {
        if (one && RES && RES.block !== NEW.block) log('ℹ Saved report was for a different block — showing only ' + one + '. Select “All GPs” and Update to fill the rest.');
        if (one && !RES) log('ℹ No earlier report saved — showing only ' + one + '. Select “All GPs” and Update once to fill the rest.');
        RES = NEW; if (!NEW.partial) RES.gpAt = NEW.gpAt; RES.gpTs = {}; for (const g of Object.keys(NEW.gpAt || {})) RES.gpTs[g] = Date.now();
      }
      RES.rows.forEach(liveStage);
      gmSet('lastRes', JSON.stringify(RES)); updateBadge();
      if (MODE() === 'iay') await updateIay(one ? [one] : (RES.order || []));
      await fillGP(); $('iay-gp').value = one; render();
      await syncTracker(one ? [one] : (RES.order || []));
    } catch (e) { log('❌ ' + e.message); $('iay-log').classList.add('open'); }
    $('iay-run').disabled = false; runLabel();
  };
})();

})();