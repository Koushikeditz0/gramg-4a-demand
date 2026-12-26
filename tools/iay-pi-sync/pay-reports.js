// =====================================================================
// Payment reports → Cloudflare D1 (through Worker gramg-photo /reports/*)
//   • Dynamic Muster Track (MR → WL → FTO → 1st / 2nd sign), pending every run, done once a night
//   • R8.1.1 FTO Status (block summary) + FTO sent to Bank (one row per FTO, per GP)
//   • R14.3 Delay Monitoring (block summary)
// All are public MIS pages (no login). Only rows that changed are sent (row hash),
// so D1 writes stay far below the free limit. Nothing is written to Supabase.
// =====================================================================
'use strict';
const crypto = require('crypto');

// ---------------- tiny HTML helpers (regex, low memory: the pending page is ~7 MB) ----------------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const dec = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? m));
const strip = (s) => dec(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const attr = (tag, n) => { const m = tag.match(new RegExp('\\s' + n + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i')); return m ? dec(m[1] ?? m[2]) : null; };

// The innermost <table> that contains `marker` → rows of { t: [text], a: [href|null] }
function tableRows(html, marker) {
  const i = html.indexOf(marker);
  if (i < 0) return null;
  const s = html.lastIndexOf('<table', i), e = html.indexOf('</table>', i);
  if (s < 0 || e < 0) return null;
  const body = html.slice(s, e);
  return body.split(/<tr\b/i).slice(1).map((tr) => {
    const t = [], a = [];
    for (const m of tr.matchAll(/<t([dh])\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)) {
      const inner = m[2].replace(/<\/t[dh]>\s*$/i, '');
      t.push(strip(inner));
      const h = inner.match(/<a\b[^>]*href\s*=\s*"([^"]*)"/i); a.push(h ? dec(h[1]) : null);
    }
    return { t, a };
  });
}

// ASP.NET form: every field as the browser would send it, plus the <select> options
function formOf(html, base) {
  const f = {}, sel = {};
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const t = m[0], name = attr(t, 'name'); if (!name) continue;
    const type = (attr(t, 'type') || 'text').toLowerCase();
    if (type === 'hidden' || type === 'text') f[name] = attr(t, 'value') || '';
    else if ((type === 'radio' || type === 'checkbox') && /\schecked\b/i.test(t)) f[name] = attr(t, 'value') || 'on';
  }
  for (const m of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const name = attr(m[1], 'name'); if (!name) continue;
    const opts = [...m[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)].map((o) => ({ v: attr(o[1], 'value') || '', t: strip(o[2]), on: /\sselected\b/i.test(o[1]) }));
    sel[name] = opts;
    if (opts.length) f[name] = (opts.find((o) => o.on) || opts[0]).v || '';   // a browser never posts an empty list; ASP.NET rejects '' (event validation)
  }
  const fm = html.match(/<form\b[^>]*\saction\s*=\s*"([^"]*)"/i);
  const action = fm ? new URL(dec(fm[1]), base).href : base;
  const btn = (suffix) => { for (const m of html.matchAll(/<input\b[^>]*>/gi)) { const n = attr(m[0], 'name'); if (n && n.endsWith(suffix)) return { name: n, value: attr(m[0], 'value') || '' }; } return null; };
  return { f, sel, action, btn };
}
const fieldName = (form, suffix) => [...Object.keys(form.f), ...Object.keys(form.sel)].find((k) => k.endsWith(suffix)) || '';

// ---------------- parsers ----------------
const DMY = /^(\d{2})[-/](\d{2})[-/](\d{4})$/;
const iso = (s) => { const m = String(s || '').trim().match(DMY); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const num = (s) => +String(s || '').replace(/[^\d.-]/g, '') || 0;
const STAGES = [[/filling/i, 'fill'], [/wage ?list/i, 'wl'], [/1st|first|I sig/i, 'sign1'], [/2nd|second|II sig/i, 'sign2']];

// Dynamic Muster Track. Columns: SNo, Panchayat, MR no, Technical staff, Record no, Work code, Closure,
// Fill status, WL date, WL no, FTO no, FTO date, 1st sign, 2nd sign. A "Pending for … since N days"
// text sits in the date column of the step that is waiting.
function parseMusterTrack(html, kind) {
  const rows = tableRows(html, 'Muster roll number');
  if (!rows) throw new Error('Muster Track table not found');
  const out = [], seen = {};
  for (const { t } of rows) {
    if (t.length < 14 || !/^\d+$/.test(t[0]) || !/\//.test(t[5])) continue;
    let stage = kind === 'done' ? 'done' : '', days = null;
    const val = (i) => { const v = t[i] || ''; if (iso(v) || !v) return iso(v); return ''; };
    for (const i of [7, 8, 10, 11, 12, 13]) {
      const m = (t[i] || '').match(/Pending for (.+?) since (\d+) day/i);
      if (m && !stage) { stage = (STAGES.find((s) => s[0].test(m[1])) || [0, 'other'])[1]; days = +m[2]; }
    }
    if (!stage) {                                  // no text: work it out from what is filled in
      const fill = /filled/i.test(t[7]);
      stage = !fill ? 'fill' : !t[9] ? 'wl' : !val(12) ? 'sign1' : !val(13) ? 'sign2' : 'other';
    }
    const r = {
      work_code: t[5], mr_no: t[2], staff: t[3], rec: t[4], closure: iso(t[6]),
      fill: /filled/i.test(t[7]) ? 'Filled' : 'Pending', wl_date: val(8), wl_no: t[9] || '', fto_no: t[10] || '', fto_date: val(11),
      sign1: val(12), sign2: val(13), stage, stage_days: days
    };
    let k = [r.work_code, r.mr_no, r.rec, r.wl_no, r.fto_no].join('|');
    seen[k] = (seen[k] || 0) + 1; if (seen[k] > 1) k += '#' + seen[k];
    out.push({ k, r });
  }
  return out;
}
const MR_COLS = ['work_code', 'mr_no', 'staff', 'rec', 'closure', 'fill', 'wl_date', 'wl_no', 'fto_no', 'fto_date', 'sign1', 'sign2', 'stage', 'stage_days'];

// R8.1.1 FTO Status, block page: one row per GP (cells 2..19 are numbers), cell 7 links to "FTO sent to Bank" of that GP
function parseFtoBlock(html) {
  const rows = tableRows(html, 'Total FTO Generated');
  if (!rows) throw new Error('FTO Status table not found');
  return rows.filter(({ t }) => t.length >= 20 && /^\d+$/.test(t[0]) && /[A-Z]/i.test(t[1]))
    .map(({ t, a }) => ({ gp: t[1].toUpperCase(), nums: t.slice(2, 20).map(num), sentUrl: a[7] || null, s1Url: a[4] || null, s2Url: a[6] || null }));
}
// R8.1.1 FTO sent to Bank, GP page: SNo, FTO no, Head, Txn, Amount, Txn processed, Amount, Txn rejected, Amount, Total processed, Invalid A/c
function parseFtoList(html) {
  const rows = tableRows(html, 'FTO No.');
  if (!rows) throw new Error('FTO list table not found');
  return rows.filter(({ t }) => t.length >= 11 && /^\d+$/.test(t[0]) && /[A-Z]/i.test(t[1])).map(({ t, a }) => {
    const m = t[1].match(/PAYREQ(\d{2})(\d{2})(\d{4})/i);
    return { k: t[1], url: a[1] || null, r: { fto_date: m ? `${m[3]}-${m[2]}-${m[1]}` : '', head: t[2], txn: num(t[3]), amt: num(t[4]), txn_ok: num(t[5]), amt_ok: num(t[6]),
      txn_rej: num(t[7]), amt_rej: num(t[8]), amt_net: num(t[9]), invalid: num(t[10]) } };
  });
}
// R8.1.1 FTO pending at 1st / 2nd signatory (also "signed"), GP page: SNo, District, Block, FTO no, Head, Signatory date, Txn, Amount, ...
// one row per FTO + budget head (count distinct FTO numbers)
function parseSign(html) {
  const rows = tableRows(html, 'Signatory Date');
  if (!rows) throw new Error('FTO signatory table not found');
  return rows.filter(({ t }) => t.length >= 8 && /^\d+$/.test(t[0]) && /PAYREQ/i.test(t[3]))
    .map(({ t }) => ({ fto: t[3], head: t[4], sign_date: iso(t[5]), txn: num(t[6]), amt: num(t[7]) }));
}
// FTO transaction detail (fto_trasction_dtl.aspx): one row per worker payment
// S.No, Block, Job card (GP), Reference no, Txn date, Applicant, WL no, A/c holder, Bank code, IFSC, Amount to credit, Credit amount,
// Status, Processed date, Bank to co-op/PO, UTR, Rejection reason, ...
function parseTxn(html) {
  const rows = tableRows(html, 'Wagelist No');
  if (!rows) throw new Error('FTO transaction table not found');
  return rows.filter(({ t }) => t.length >= 17 && /^\d+$/.test(t[0])).map(({ t }) => {
    const status = t[12] || '', utr = t[15] || '';
    const cls = /reject|fail|return/i.test(status) ? 'rej' : (/credit|process|success|paid/i.test(status) || utr) ? 'ok' : 'pend';
    return { jc: t[2].replace(/\s*\(.*$/, ''), ref: t[3], date: iso(t[4]), name: t[5], wl: t[6], amt: num(t[11]) || num(t[10]),
      status, pdate: iso(t[13]), utr, reason: t[16] || '', cls };
  });
}
// paid money is kept per WL (one row), only rejected / pending workers are kept one by one (keeps D1 small)
function sumTxn(rows) {
  const wl = new Map(), rej = [], seen = {};
  for (const x of rows) {
    const w = wl.get(x.wl) || [x.wl, 0, 0, 0, 0, 0, 0, 0, ''];
    w[1]++;
    if (x.cls === 'ok') { w[2]++; w[3] += x.amt; } else if (x.cls === 'rej') { w[4]++; w[5] += x.amt; } else { w[6]++; w[7] += x.amt; }
    if ((x.pdate || '') > w[8]) w[8] = x.pdate;
    wl.set(x.wl, w);
    if (x.cls !== 'ok') {
      let k = [x.jc, x.wl, x.ref].join('|'); seen[k] = (seen[k] || 0) + 1; if (seen[k] > 1) k += '#' + seen[k];
      rej.push([k, x.jc, x.name, x.wl, x.amt, x.date, x.status, x.reason.slice(0, 200)]);
    }
  }
  return { wl: [...wl.values()], rej };
}
const FTO_COLS = ['fto_date', 'head', 'txn', 'amt', 'txn_ok', 'amt_ok', 'txn_rej', 'amt_rej', 'amt_net', 'invalid'];

// R14.3 Delay Monitoring, block page: SNo, Panchayat, T+1 attendance, T+4 MB, T+5 WL, T+6 1st sign, T+7 2nd sign
function parseDelay(html) {
  const rows = tableRows(html, 'Attendance not filled');
  if (!rows) throw new Error('Delay Monitoring table not found');
  return rows.filter(({ t }) => t.length >= 7 && /^\d+$/.test(t[0]) && /[A-Z]/i.test(t[1])).map(({ t }) => ({ gp: t[1].toUpperCase(), nums: t.slice(2, 7).map(num) }));
}

// ---------------- runner ----------------
const hashOf = (cols, r) => crypto.createHash('sha1').update(JSON.stringify(cols.map((c) => r[c] ?? ''))).digest('base64').slice(0, 12);
const panToPrefix = (code) => /^\d{10}$/.test(code) ? `WB-${code.slice(2, 4)}-${code.slice(4, 7)}-${code.slice(7, 10)}` : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeRunner(o) {
  // o: { url, key, mtUrl, ftoUrl, delayUrl, gps:[] (names), prefixes:[] (Gram Setu GPs, null = all), dist, blk, maxRows, dry, log, dataDir, fetch, gap }
  const gap = o.gap ?? 3000, log = o.log || console.log;
  let budget = o.maxRows || 6000;
  // read the whole page first, then pause (a body left unread while we wait gets cut by the portal);
  // a dropped connection is tried again up to 3 times. `step` names the step in the log.
  // the portal keeps the chosen State/District in the ASP.NET session: keep its cookies (also those set on a
  // redirect, e.g. payload= link → Digest link), else every post-back starts a new empty session (0 districts)
  const jar = new Map();
  const keepCookies = (r) => {
    const list = r.headers && typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    for (const c of list) { const m = c.match(/^\s*([^=;\s]+)=([^;]*)/); if (m) jar.set(m[1], m[2]); }
  };
  async function send(url, opts) {
    let method = opts.method || 'GET', body = opts.body;
    for (let hop = 0; hop < 6; hop++) {
      const headers = { ...(opts.headers || {}) };
      if (jar.size) headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
      const r = await o.fetch(url, { ...opts, method, body, headers, redirect: 'manual' });
      keepCookies(r);
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) return r;
      try { await r.text(); } catch (e) {}
      url = new URL(to, url).href;
      if (r.status !== 307 && r.status !== 308) { method = 'GET'; body = undefined; }
    }
    throw new Error('too many redirects');
  }
  async function fetchPage(step, url, opts) {
    let last;
    for (let i = 1; i <= 3; i++) {
      try {
        const r = await send(url, opts);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const t = await r.text();
        await sleep(gap); return t;
      } catch (e) {
        last = e; const why = (e.cause && (e.cause.code || e.cause.message)) || '';
        log(`    … ${step}: ${e.message}${why ? ' (' + why + ')' : ''}${i < 3 ? ', trying again' : ''}`);
        if (/^HTTP 4/.test(e.message)) break;
        await sleep(Math.max(gap, 5000) * i);
      }
    }
    throw new Error(step + ' — ' + last.message);
  }
  // the portal's compressed (gzip) answers to post-backs arrive broken (Z_DATA_ERROR), so ask for plain pages
  const PLAIN = { 'Accept-Encoding': 'identity' };
  const get = (url, step) => fetchPage(step || 'open ' + url.split('?')[0].split('/').pop(), url, { headers: PLAIN });
  const post = (form, fields, referer, step) => fetchPage(step || 'post-back', form.action,
    { method: 'POST', headers: { ...PLAIN, 'Content-Type': 'application/x-www-form-urlencoded', Referer: referer, Origin: new URL(form.action).origin }, body: new URLSearchParams(fields).toString() });
  async function worker(method, route, body) {
    const r = await o.fetch(o.url + '/reports/' + route, { method, headers: { 'Content-Type': 'application/json', 'X-Register-Key': o.key }, body: body ? JSON.stringify(body) : undefined });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
    if (!r.ok) throw new Error('Worker ' + r.status + ' ' + ((j && j.error) || t.slice(0, 100)));
    return j || {};
  }
  // send only what changed compared with D1
  async function sync(t, kind, prefix, cols, list) {
    const rows = list.map(({ k, r }) => [k, hashOf(cols, r), ...cols.map((c) => r[c] ?? null)]);
    if (o.dry) return { total: rows.length, up: rows.length, del: 0, dry: true, sample: rows.slice(0, 2) };
    const have = new Map(((await worker('GET', `keys?t=${t}&kind=${kind}&prefix=${prefix}`)).keys || []).map((x) => [x[0], x[1]]));
    let up = rows.filter((r) => have.get(r[0]) !== r[1]);
    const mine = new Set(rows.map((r) => r[0]));
    let del = [...have.keys()].filter((k) => !mine.has(k));
    if (!rows.length && have.size > 20) { log(`    ⚠ ${prefix} ${t}/${kind}: portal gave 0 rows, D1 has ${have.size} — nothing deleted`); del = []; }
    let left = 0;
    // the row limit per run is for the big Muster Track lists only; FTO lists are small and must never wait behind them
    if (t === 'mr') { if (up.length > budget) { left = up.length - budget; up = up.slice(0, Math.max(0, budget)); } budget -= up.length; }
    // Worker accepts max 300 rows + keys per push (rows AND deleted keys together) → 150 each (2026-12-09: 250+250 gave 413 TOO_MANY)
    const CH = 150;
    for (let i = 0; i < Math.max(up.length, del.length, 1); i += CH) {
      const last = i + CH >= Math.max(up.length, del.length);
      await worker('POST', 'push', { t, kind, prefix, rows: up.slice(i, i + CH), del: del.slice(i, i + CH), total: last && !left ? rows.length : undefined });
    }
    return { total: rows.length, up: up.length, del: del.length, left };
  }

  async function musterTrack(kinds, names) {
    let html = await get(o.mtUrl, 'open Muster Track'), form = formOf(html, o.mtUrl);
    const nState = fieldName(form, 'ddl_state'), nDist = fieldName(form, 'ddl_dist'), nBlk = fieldName(form, 'ddl_blk'), nPan = fieldName(form, 'ddl_pan'), nPay = 'ctl00$ContentPlaceHolder1$Rbtn_pay';
    if (!nDist || !nBlk || !nPan) throw new Error('Muster Track form not found (portal page changed?)');
    const pick = (name, text) => (form.sel[name] || []).find((x) => x.t.toUpperCase() === String(text).toUpperCase());
    const back = async (name, value) => { html = await post(form, { ...form.f, [name]: value, __EVENTTARGET: name, __EVENTARGUMENT: '' }, o.mtUrl, 'pick ' + name.split('$').pop()); form = formOf(html, o.mtUrl); };
    const keep = (why) => {                                // save the page the portal gave, to see what went wrong
      if (!o.dataDir) return why;
      try { require('fs').writeFileSync(require('path').join(o.dataDir, 'muster-track-debug.html'), html); const tt = strip((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').slice(0, 80); return why + ' (page saved: data/muster-track-debug.html' + (tt ? ', title: ' + tt : '') + ')'; } catch (e) { return why; }
    };
    if (!pick(nDist, o.dist) && nState) {                 // state is not chosen yet: choose West Bengal (state_code in the link, else 32)
      const code = (o.mtUrl.match(/state_code=(\d+)/) || [])[1] || '32';
      const st = (form.sel[nState] || []).find((x) => x.v === code || /WEST BENGAL/i.test(x.t));
      if (!st) throw new Error(keep('State ' + code + ' not in Muster Track list'));
      await back(nState, st.v);
    }
    const d = pick(nDist, o.dist);
    if (!d) throw new Error(keep('District ' + o.dist + ' not in Muster Track list (' + (form.sel[nDist] || []).length + ' districts seen)'));
    if (form.f[nDist] !== d.v || !pick(nBlk, o.blk)) await back(nDist, d.v);
    const b = pick(nBlk, o.blk); if (!b) throw new Error(keep('Block ' + o.blk + ' not in Muster Track list'));
    if (form.f[nBlk] !== b.v || !(form.sel[nPan] || []).some((x) => /^\d{10}$/.test(x.v))) await back(nBlk, b.v);
    const pans = (form.sel[nPan] || []).filter((x) => /^\d{10}$/.test(x.v)).map((x) => ({ code: x.v, name: x.t.toUpperCase(), prefix: panToPrefix(x.v) }));
    for (const p of pans) names[p.name] = p.prefix;
    const want = o.gps && o.gps.length ? pans.filter((p) => o.gps.includes(p.name))
      : o.prefixes ? pans.filter((p) => o.prefixes.includes(p.prefix)) : pans;
    const btn = form.btn('$Button1');
    const res = [];
    for (const p of want) for (const kind of kinds) {
      try {
        const fields = { ...form.f, [nPan]: p.code, [nPay]: kind === 'done' ? '0' : '1', __EVENTTARGET: '', __EVENTARGUMENT: '' };
        if (btn) fields[btn.name] = btn.value || 'submit';
        html = await post(form, fields, o.mtUrl, `${p.name} ${kind}`); form = formOf(html, o.mtUrl);
        const list = parseMusterTrack(html, kind);
        const s = await sync('mr', kind, p.prefix, MR_COLS, list);
        log(`  💳 ${p.name}: Muster Track ${kind} ${s.total} rows → ${s.dry ? 'dry run' : `${s.up} changed, ${s.del} removed${s.left ? `, ${s.left} next run` : ''}`}`);
        res.push({ gp: p.name, kind, ...s });
      } catch (e) { log(`  ⚠ ${p.name}: Muster Track ${kind} — ${e.message}`); res.push({ gp: p.name, kind, error: e.message }); }
    }
    return res;
  }

  // block code / GP code from the codes the portal puts in a page's own form address (block_code=3208005, panchayat_code=3208005014)
  const codeIn = (html, k) => ((html.match(/<form\b[^>]*\saction\s*=\s*"([^"]*)"/i) || [])[1] || '').match(new RegExp(k + '=(\\d+)')) || [];
  // FTOs waiting at 1st / 2nd sign + worker-wise payment of each FTO (only GPs in o.txnGps, e.g. Petla first)
  async function ftoDetail(g, prefix, list) {
    const sign = [];
    for (const [stage, url, cnt] of [['s1', g.s1Url, g.nums[2]], ['s2', g.s2Url, g.nums[4]]]) {
      if (!cnt || !url) continue;
      for (const x of parseSign(await get(new URL(url, o.ftoUrl).href, `${g.gp} ${stage === 's1' ? '1st' : '2nd'} sign pending`))) sign.push([stage, x.fto, x.head, x.sign_date, x.txn, x.amt]);
    }
    if (!o.dry) await worker('POST', 'sign', { prefix, rows: sign.slice(0, 300) });
    const seen = o.txnSeen ? (o.txnSeen[prefix] = o.txnSeen[prefix] || {}) : {};
    let pages = 0, rej = 0, wls = 0, skip = 0;
    for (const it of list) {
      if (!it.url) continue;
      const h = hashOf(FTO_COLS, it.r);
      if (seen[it.k] === h) { skip++; continue; }        // FTO unchanged since it was last read: nothing new inside
      if (pages >= (o.txnMax || 40)) break;              // the rest next run
      const s = sumTxn(parseTxn(await get(new URL(it.url, o.ftoUrl).href, `${g.gp} FTO ${it.k.slice(-8)} transactions`))); pages++;
      rej += s.rej.length; wls += s.wl.length;
      if (!o.dry) { await worker('POST', 'ftox', { prefix, fto: it.k, wl: s.wl.slice(0, 500), rej: s.rej.slice(0, 300) }); seen[it.k] = h; }
    }
    log(`  💳 ${g.gp}: waiting for sign ${new Set(sign.map((x) => x[0] + x[1])).size} FTO · ${pages} FTO read (${wls} WL, ${rej} rejected/pending worker${skip ? `, ${skip} unchanged` : ''})${o.dry ? ' → dry run' : ''}`);
    return { sign: sign.length, pages, wls, rej };
  }

  async function ftoReports(names, blkCode, day, html) {
    html = html || await get(o.ftoUrl);
    const gpRows = parseFtoBlock(html);
    if (!o.dry) await worker('POST', 'snap', { t: 'fto_blk', blk: blkCode, day, rows: gpRows.map((g) => [g.gp, ...g.nums]) });
    log(`  💳 FTO Status block summary: ${gpRows.length} GP${o.dry ? ' (dry run)' : ''}`);
    const res = [];
    for (const g of gpRows) {
      if (o.gps && o.gps.length && !o.gps.includes(g.gp)) continue;
      let prefix = names[g.gp], page = null;
      try {
        if (!prefix && g.sentUrl) {                      // GP code not known yet (Muster Track never worked): read it from the GP page
          page = await get(new URL(g.sentUrl, o.ftoUrl).href);
          prefix = panToPrefix(codeIn(page, 'panchayat_code')[1] || ''); if (prefix) names[g.gp] = prefix;
        }
        if (!prefix || (o.prefixes && !o.prefixes.includes(prefix))) continue;
        const list = g.sentUrl ? parseFtoList(page || await get(new URL(g.sentUrl, o.ftoUrl).href)) : [];
        const s = await sync('fto', 'sent', prefix, FTO_COLS, list);
        log(`  💳 ${g.gp}: FTO sent to bank ${s.total} → ${s.dry ? 'dry run' : `${s.up} changed`}`);
        if (o.txnGps !== false && (!o.txnGps || o.txnGps.includes(prefix))) {   // null = every GP read here
          try { s.detail = await ftoDetail(g, prefix, list); } catch (e) { log(`  ⚠ ${g.gp}: FTO sign / transactions — ${e.message}`); s.detail = { error: e.message }; }
        }
        res.push({ gp: g.gp, ...s });
      } catch (e) { log(`  ⚠ ${g.gp}: FTO list — ${e.message}`); res.push({ gp: g.gp, error: e.message }); }
    }
    return res;
  }

  async function delay(blkCode, day) {
    const rows = parseDelay(await get(o.delayUrl));
    if (!o.dry) await worker('POST', 'snap', { t: 'delay', blk: blkCode, day, rows: rows.map((g) => [g.gp, ...g.nums]) });
    log(`  💳 Delay Monitoring: ${rows.length} GP${o.dry ? ' (dry run)' : ''}`);
    return rows.length;
  }

  return async function run({ done }) {
    budget = o.maxRows || 6000;
    const names = {}, out = { at: new Date().toISOString(), mr: [], fto: [], errors: [] };
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    if (o.muster) try { out.mr = await musterTrack(done ? ['pending', 'done'] : ['pending'], names); } catch (e) { out.errors.push('Muster Track: ' + e.message); log('  ❌ Muster Track: ' + e.message); }
    // FTO and Delay do not depend on Muster Track: GP names → codes from the last good run, block code from the GP codes
    if (!Object.keys(names).length && o.names) Object.assign(names, o.names);
    out.names = names;
    let blkCode = (Object.values(names)[0] || '').slice(0, 9) || o.blkCode || '', ftoHtml = null;
    if (!blkCode && o.ftoUrl) {
      try { ftoHtml = await get(o.ftoUrl); const c = codeIn(ftoHtml, 'block_code')[1] || ''; if (/^\d{7}$/.test(c)) blkCode = `WB-${c.slice(2, 4)}-${c.slice(4, 7)}`; }
      catch (e) { out.errors.push('FTO: ' + e.message); log('  ❌ FTO: ' + e.message); }
    }
    if (!blkCode) { out.errors.push('block code not known (set PAY_BLOCK_CODE like WB-08-005)'); return out; }
    if (o.ftoUrl) { try { out.fto = await ftoReports(names, blkCode, day, ftoHtml); } catch (e) { out.errors.push('FTO: ' + e.message); log('  ❌ FTO: ' + e.message); } }
    if (o.delayUrl) { try { out.delay = await delay(blkCode, day); } catch (e) { out.errors.push('Delay: ' + e.message); log('  ❌ Delay: ' + e.message); } }
    return out;
  };
}

module.exports = { makeRunner, parseMusterTrack, parseFtoBlock, parseFtoList, parseSign, parseTxn, sumTxn, parseDelay, formOf, tableRows, panToPrefix, MR_COLS, FTO_COLS };
