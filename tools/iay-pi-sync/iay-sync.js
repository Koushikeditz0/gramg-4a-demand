// =====================================================================
// IAY Pi Sync — reads the VB-G RAM G public reports (no login) on a
// schedule and sends every GP to the IAY Tracker with the sync key.
// Same logic as the IAY Phase Report Tampermonkey script (v1.5).
// Runs on the Raspberry Pi in Docker; see README.md.
// =====================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

// ---------------- settings (environment) ----------------
const env = (k, d = '') => (process.env[k] ?? d).toString().trim();
const DEF_R42 = 'https://vbgramgrep.dord.gov.in/VBGRAMG/state_html/emuster_wagelist_rpt.aspx?payload=mra54Uu8laNZI34hvKIE-5k_pP7-31RidT7GTSwxm5FexhzWpJwNSljk1nFferYIEf8WqSw4Y69WQXYK5BVpw8VgrYWJr7gURgRmgevWMYaYGGAbFun9s8-iSkLHsYCdSnxjhAFeYqwNXrJ6pd4Dt7DxZD-CzAvp8i1zU7O16I4TUVVCk2sEkPtOmxKTrk1At2WlCodZpjscMXEikGcntgh8iV0_2MA8Gt3C3Hm-AxkyPqSdrlVOezkkX7RLxoYztm8EAYF39mWGn-GOxfzO2w';
const DEF_R44 = 'https://vbgramgrep.dord.gov.in/VBGRAMG/MusterRolle_EMBStatus.aspx?payload=9qDQUZsAUOG5iiARC7AliJth0w2VNI65QaU_Irysay8iLyB8s064fVzwaCEM2nnFdgg7IHFXTnbwlopZuuxt4qpxZ1fwphYX-Ww6G7uvBfYHlAuN_RB1tPxTpzzBTesGvBQ1qcuXFmSCC7QPAMHrtXWSv4lHuGHc-4LjbEm61I_nAnnB17M2VipwzI3oabgNrQsx-LpMzJfhzU734I0A4NDiFK8YpGdmFJDB86D2CBp5wz6uC_jflCMQwcTDJgXv4Kj2TclJAJJ_i5mArIINyu5VtnkIdQtlf6CPhXHpzA6le7H438pBZd46A0oVqyLxeV1yf2pfx7c61aCqbe8-xg';
const DEF_R612 = 'https://vbgramgrep.dord.gov.in/VBGRAMG/dynamic_work_details.aspx?page=S&lflag=eng&state_name=WEST+BENGAL&state_code=32&fin_year=2026-2027&source=national&Digest=Om3Z2J84Nryldk761ZlDmg';
const CFG = {
  key: env('SYNC_KEY'),
  every: Math.max(15, +env('INTERVAL_MIN', '60') || 60),          // minutes between runs (min 15)
  hours: env('ACTIVE_HOURS', '6-23'),                              // run only between these hours (IST)
  gps: env('GPS').split(',').map(s => s.trim().toUpperCase()).filter(Boolean),   // empty = whole block
  r42: env('R42_URL') || DEF_R42,
  r44: env('R44_URL') || DEF_R44,
  r612: env('R612_URL') || DEF_R612,
  emp: (() => { try { return JSON.parse(env('EMP_URLS', '{}')); } catch (e) { console.error('EMP_URLS is not valid JSON — ignored'); return {}; } })(),
  ua: env('USER_AGENT', 'Mozilla/5.0 (X11; Linux aarch64) GRAMG-IAY-Sync/1.0'),
  once: process.argv.includes('--once'),
  dry: process.argv.includes('--dry-run'),
  dataDir: env('DATA_DIR', '/data'),
  // morning message (ntfy)
  ntfyUrl: env('NTFY_URL').replace(/\/+$/, ''),          // e.g. http://192.168.0.10:2586  (empty = off)
  ntfyTopic: env('NTFY_TOPIC', 'iay-report'),
  ntfyToken: env('NTFY_TOKEN'),
  digestAt: env('DIGEST_TIME', '09:00'),
  digestGp: env('DIGEST_GP').toUpperCase(),                // e.g. PETLA = message only for this GP; empty = whole block                  // India time, HH:MM
  publicUrl: env('PUBLIC_URL'),                           // the public report link (opens when the message is tapped)
  digestNow: process.argv.includes('--digest-now'),
  // Work Register (R6.12, every category) → Cloudflare Worker → R2. Empty REGISTER_URL = off.
  regUrl: env('REGISTER_URL').replace(/\/+$/, ''),       // e.g. https://gramg-photo.koushikeditz0.workers.dev
  regKey: env('REGISTER_KEY'),                            // same text as the Worker secret REGISTER_KEY
  regAt: env('REGISTER_AT', '21:00'),                     // once a day, the first run after this time (IST)
  regDist: env('REGISTER_DISTRICT'), regBlock: env('REGISTER_BLOCK'),
  regNow: process.argv.includes('--register-now'),
  // Payment reports (Muster Track, FTO, Delay) → Worker /reports → Cloudflare D1. Same Worker + key as Work Register.
  payUrl: (env('PAY_URL') || env('REGISTER_URL')).replace(/\/+$/, ''),
  payKey: env('PAY_KEY') || env('REGISTER_KEY'),
  payOn: env('PAY_REPORTS', 'on').toLowerCase() !== 'off',
  payEvery: Math.max(60, +env('PAY_EVERY_MIN', '120') || 120),   // minutes between daytime runs (min 60)
  payHours: env('PAY_HOURS', '9-21'),                            // daytime runs only between these hours (IST)
  payNightAt: env('PAY_NIGHT_AT', '02:00'),                      // night run: pending + done (paid) + all
  payGps: env('PAY_GPS').split(',').map(s => s.trim().toUpperCase()).filter(Boolean),   // empty = every GP of the block
  payMax: Math.max(500, +env('PAY_MAX_ROWS', '6000') || 6000),
  payTxnGps: env('PAY_TXN_GPS').split(',').map(s => s.trim().toUpperCase()).filter(Boolean),   // FTO sign + worker-wise payment: empty = every GP the payment reports run for (Gram Setu GPs), or only these   // changed rows sent per run (D1 free = 100,000 writes/day)
  mtUrl: env('MT_URL', 'https://vbgramgrep.dord.gov.in/VBGRAMG/dynamic_muster_track.aspx?payload=MW9ktei4zNB1IgnBAkLk9-UKAQTuQe0PK38wfijU525znaX0EILIzE1toOddmbZV9D7XaGKsVT7eZ2ozFd1cmOUn-MLo8vDJLdkSJi5gaAWDAFLOla17oEN1gkIxwtNBV0GM0J03xshN2F-ngVBJEA'),
  ftoUrl: env('FTO_URL', 'https://vbgramgrep.dord.gov.in/VBGRAMG/FTO/FTOReport.aspx?payload=dhio20avSS-%2DlJ_oddNpKHgNIMM4KROmyIy0KM4YFffzOcHc9lhx0xkzTv2xLkKaIb_zVqT-IB7QIBlNQLPo5rU6XmHvt0eZc5ZW5jLC5QQlyAD4Lza10H7bofsUJ5XikgR978Y7mcCPS2Fbt8qsjNr2sYdc2luwlT5E8n5O4o33hOIr5aWD3zV1Xx47zRBUZ_XUbIoCk4_m-lcIDyfZtrl-0ewU63wHtxztGNJfvCa4pMW3412f09s3Qh1PrkorSBlA8s9lrkBs4ZXjfOAURy7-o1JVeglXL4l4NN3smjnT4jmuCusAZgJ-efKVVNff'),
  delayUrl: env('DELAY_URL', 'https://vbgramgrep.dord.gov.in/vbgramg/no_of_mrs_report.aspx?payload=ij1IvDBavqSjudQJUN4jUI2WchG0HRfkfMEOC0Ru0Y2BmVOT0DNAnpne5hNbvyl4w2KdKDitI2X-fCN16rps_dB9m2AxO1qVVtQy3hxu69ofLdTPadpxaiHXv9Xvl2HfKeUWM_jyHb_RAa7aC4Nt7W5amvQhFLomhwDhMPNzSSYW6fNvK1LXqMhY6BPy-B66l8yRJQZvAAqHgQ0lp_X0ks6KC3Ts6_WgeLeJbaLceZ-ZCi35wH6A7LC_JczM5ikJAYJ3_h32zdOABxNgPbzaevZDc96jW3jsbdJ81Z9zKOd4qWarIb0OdJqjbxC62P9y'),
  payNow: process.argv.includes('--pay-now'),
  payDone: process.argv.includes('--with-done'),
  // Today's NMMS person-days of the whole block (public NMMS Daily Attendance) → Worker /reports → D1
  nmmsOn: env('NMMS_TODAY', 'off').toLowerCase() === 'on',     // off: the Worker now reads NMMS live itself (2026-12-03)
  nmmsEvery: Math.max(30, +env('NMMS_EVERY_MIN', '60') || 60),  // minutes between runs (also limited by INTERVAL_MIN)
  nmmsHours: env('NMMS_HOURS', '7-20'),                          // only between these hours (IST)
  nmmsUrl: env('NMMS_URL'),                                      // empty = built-in link
  nmmsNow: process.argv.includes('--nmms-now'),
  // PBA MR mandays (2026-12-06): count P marks on each filled MR page (no wage list yet) → Gram Setu (SQL v251)
  mdOn: env('MR_DAYS', 'on').toLowerCase() !== 'off',
  mdMax: Math.max(20, +env('MR_DAYS_MAX', '400') || 400)          // MR pages read per run (rest next run)
};
const TRK_URL = 'https://wbzybizfpdalpukfzefk.supabase.co/rest/v1/rpc/iay_sync_gp';
const TRK_PUB = 'sb_publishable_fCY9paYMNTyepXdI7YRhkw_2u85P7bn';   // public key (same as the website)

const log = (...a) => console.log(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }), '|', ...a);

// ---------------- browser-like globals for the portal reader ----------------
const win = new JSDOM('').window;
global.DOMParser = win.DOMParser;
const nodeFetch = global.fetch;
const jar = new Map();                                   // host -> Map(name -> value)
global.fetch = async (url, opts = {}) => {
  const u = new URL(url), cj = jar.get(u.host) || new Map();
  const headers = Object.assign({ 'User-Agent': CFG.ua, Accept: 'text/html,application/xhtml+xml,*/*' }, opts.headers || {});
  if (cj.size) headers.Cookie = [...cj].map(([k, v]) => k + '=' + v).join('; ');
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 120000);
  try {
    const r = await nodeFetch(url, { method: opts.method || 'GET', headers, body: opts.body, redirect: 'follow', signal: ctl.signal });
    const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    if (sc.length) { for (const c of sc) { const m = c.match(/^([^=;]+)=([^;]*)/); if (m) cj.set(m[1].trim(), m[2]); } jar.set(u.host, cj); }
    return r;
  } finally { clearTimeout(t); }
};
const VBR = require('./vbr-core.js');

// ---------------- same work/phase logic as the userscript ----------------
const TGT = 90;
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const isIAY = o => /\/IAY\//i.test(o.code);
const regNo = s => (String(s || '').match(/REG\.?\s*NO\.?\s*([A-Z0-9]+)/i) || [])[1] || '';
const endOf = o => { const p = String(o.dates || '').split('--'); const m = (p[1] || p[0] || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
const startOf = o => { const m = String(o.dates || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? new Date(+m[3], m[2] - 1, +m[1]) : null; };
const notFilled = o => !o.filled && !o.zero && !o.meas && !o.wlDate && !o.wlNo;
function liveStage(o) {
  const e = endOf(o), t = today0(); if (!e) return o;
  if (notFilled(o)) o.stage = e > t ? 'MR Running' : (+e === +t ? 'Fill Today' : 'MR Fill Pending');
  return o;
}
function phStatus(o) {
  if (o.zero) return 'Zero';
  if (o.wlDate || o.wlNo) return 'WL Generated';
  if (o.filled || o.meas) return 'Filled';
  const s0 = startOf(o); if (s0 && s0 > today0()) return 'Not Started';
  liveStage(o); return o.stage === 'Fill Today' ? 'Fill Today' : o.stage === 'MR Running' ? 'Running' : 'Not Filled';
}
function iayWorks(gp, rows, meta, emp) {
  const W = {};
  for (const o of rows) if (o.gp === gp && isIAY(o)) (W[o.code] ||= { code: o.code, wn: o.name, mrs: [] }).mrs.push(o);
  for (const c in meta) W[c] ||= { code: c, wn: meta[c].wn, mrs: [] };
  const pc = {}; for (const c of Object.keys(W)) { const x = c.split('/')[0]; pc[x] = (pc[x] || 0) + 1; }
  const gpCode = Object.keys(pc).sort((a, b) => pc[b] - pc[a])[0];
  for (const c in emp) if (!gpCode || c.split('/')[0] === gpCode) W[c] ||= { code: c, wn: '', mrs: [] };
  return Object.values(W).map(w => {
    const m = meta[w.code] || {}, ws = emp[w.code] || [];
    const b = ws.find(x => x.jc && x.jc === m.jcn) || ws[0] || {};
    w.wn = w.wn || m.wn || ''; w.reg = regNo(w.wn);
    w.ben = b.name || ''; w.vill = b.vill || ''; w.jc = m.jcn || b.jc || '';
    w.others = ws.filter(x => x !== b).map(x => x.name).join(', ');
    w.st = m.st || '';
    w.days = Math.max(m.tm || 0, ws.reduce((s, x) => s + (x.days || 0), 0));
    w.ph = w.mrs.slice().sort((a, b) => (startOf(a) - startOf(b)) || (+a.mr - +b.mr)).map(o => ({ mr: o.mr, dates: o.dates, s: phStatus(o), wl: o.wlNo || '', wd: o.wlDate || '' }));
    const wlp = w.ph.filter(x => x.wl || x.wd), done = w.ph.filter(x => x.s === 'Filled' || x.s === 'WL Generated').length;
    w.wlTxt = done ? `${wlp.length} of ${done}` : '';
    w.wlNo = [...new Set(wlp.flatMap(x => String(x.wl).split(/,\s*/)).filter(Boolean))].join(', ');
    w.wlDate = [...new Set(wlp.flatMap(x => String(x.wd).split(/,\s*/)).filter(Boolean))].join(', ');
    return w;
  });
}
const isoD = s => { const m = String(s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const gpPrefix = code => { const m = String(code || '').match(/^32(\d{2})(\d{3})(\d{3})/); return m ? `WB-${m[1]}-${m[2]}-${m[3]}` : ''; };
function payload(list) {
  const pc = {};
  for (const w of list) { const p = gpPrefix(w.code); if (p) pc[p] = (pc[p] || 0) + 1; }
  const prefix = Object.keys(pc).sort((a, b) => pc[b] - pc[a])[0] || '';
  const ws = list.filter(w => gpPrefix(w.code) === prefix);
  return {
    prefix,
    works: ws.map(w => ({ work_code: w.code, reg_no: w.reg || '', ben_name: (w.ben || '') + (w.others ? ' (+' + w.others + ')' : ''), jcn: w.jc || '',
      village: w.vill || '', work_status: w.st || '', mandays: String(w.days || 0), wl_info: w.wlTxt || '', wl_no: w.wlNo || '', wl_date: isoD(w.wlDate) })),
    mrs: ws.flatMap(w => w.ph.map((p, i) => { const d = String(p.dates || '').split('--'); return { work_code: w.code, mr_no: String(p.mr), seq: String(i + 1), start_date: isoD(d[0]), end_date: isoD(d[1] || d[0]), status: p.s }; }))
  };
}
// MR-wise report of ALL works → Gram Setu Admin 💸 Pipeline (SQL v220)
function mrPayload(gp, rows) {
  const mine = rows.filter(o => o.gp === gp && o.code && o.mr);
  const pc = {}; for (const o of mine) { const x = gpPrefix(o.code); if (x) pc[x] = (pc[x] || 0) + 1; }
  const prefix = Object.keys(pc).sort((a, b) => pc[b] - pc[a])[0] || '';
  return { prefix, rows: mine.filter(o => gpPrefix(o.code) === prefix).map(o => {
    const d = String(o.dates || '').split('--');
    return { code: o.code, name: o.name || '', mr: String(o.mr), type: o.type || '', from: (d[0] || '').trim(), to: (d[1] || d[0] || '').trim(),
      filled: !!o.filled, zero: !!o.zero, meas: o.meas || '', verif: o.verif || '', tot: +(o.tot || 0).toFixed(2), usk: +(o.usk || 0).toFixed(2), mat: +(o.mat || 0).toFixed(2),
      wl_date: o.wlDate || '', wl_no: o.wlNo || '', md: mdGet(mdKey(o)) ? String(mdGet(mdKey(o)).d) : '', amt: mdGet(mdKey(o)) && mdGet(mdKey(o)).a > 0 ? String(mdGet(mdKey(o)).a) : '' };
  }) };
}
// ---------------- mandays of filled MRs (PBA: no e-MB, so no amount) ----------------
// One filled MR page = attendance grid. Mandays = number of "P" cells; after payment the
// "Total Attendance" column has the number, used when there are no P marks.
const MD_FILE = () => path.join(CFG.dataDir, 'mr-days.json');
let md = (() => { try { return JSON.parse(fs.readFileSync(MD_FILE(), 'utf8')); } catch (e) { return {}; } })();
md.days ||= {}; md.okGps ||= [];
const mdGet = k => { const v = md.days[k]; return v == null ? null : typeof v === 'number' ? { d: v, a: 0, t: 0 } : v; };
const saveMd = () => { try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(MD_FILE(), JSON.stringify(md)); } catch (e) {} };
const mdKey = o => String(o.code).toUpperCase() + '|' + String(o.mr);
const needDays = o => /\/IAY\//i.test(o.code) && o.filled && !o.zero && !o.wlNo && !o.wlDate && !(+o.tot > 0) && o.link;
function parseMandays(doc) {
  const T = [...doc.querySelectorAll('table')].filter(t => !t.querySelector('table') && /Total\s*Attend/i.test(t.textContent));
  for (const t of T) {
    const rows = [...t.rows], hi = rows.findIndex(r => /Total\s*Attend/i.test(r.textContent)); if (hi < 0) continue;
    const hdr = [...rows[hi].cells].map(c => c.textContent.replace(/\s+/g, ' ').trim());
    const iTot = hdr.findIndex(h => /Total\s*Attend/i.test(h));
    // 2026-12-06 (Koushik): after "Payment only" the page has the money → Total Cash payment (else Amt Due)
    let iCash = hdr.findIndex(h => /Total\s*Cash/i.test(h)); if (iCash < 0) iCash = hdr.findIndex(h => /Amt\s*Due/i.test(h));
    const money = x => parseFloat(String(x || '').replace(/[,₹\s]/g, '')) || 0;
    let days = 0, workers = 0, amt = 0;
    for (const r of rows.slice(hi + 1)) {
      const c = [...r.cells].map(x => x.textContent.replace(/\s+/g, ' ').trim());
      if (!/^\d+$/.test(c[0] || '') || !/[A-Z]{2}-\d{2}-\d{3}/i.test(c.slice(1, 3).join(' '))) continue;   // worker rows only
      workers++;
      const p = c.filter(x => /^P$/i.test(x)).length;
      const extra = Math.max(0, c.length - hdr.length);   // data rows have one cell per day where the header has one "Daily Attendance" cell
      let tot = 0;
      if (!p && iTot >= 0) tot = parseFloat(c[iTot + extra]) || 0;   // after payment: number in Total Attendance
      days += p || tot;
      if (iCash >= 0) amt += money(c[iCash + extra]);
    }
    if (workers) return { days, workers, amt: Math.round(amt * 100) / 100 };
  }
  const m = /Total\s*man\s*days\s*:?\s*(\d+(?:\.\d+)?)/i.exec(doc.body ? doc.body.textContent : '');
  return m ? { days: +m[1], workers: 0, amt: 0 } : null;
}
async function readDays(gp, rows) {
  if (!CFG.mdOn) return;
  const mine = rows.filter(o => o.gp === gp && needDays(o));
  const keep = new Set(mine.map(mdKey));
  for (const k of Object.keys(md.days)) if (k.startsWith(mine[0] ? mine[0].code.slice(0, 10).toUpperCase() : '\0') && !keep.has(k)) delete md.days[k];   // WL made → forget
  // new MRs first; then MRs read before "Payment only" was done (no money yet), again after a day
  const day = 864e5, now = Date.now();
  const todo = mine.filter(o => !mdGet(mdKey(o))).concat(mine.filter(o => { const v = mdGet(mdKey(o)); return v && !(v.a > 0) && now - (v.t || 0) > day; }));
  const lim = CFG.dry ? Math.min(20, CFG.mdMax) : CFG.mdMax;
  if (!todo.length) return;
  if (!CFG.dry && !md.okGps.includes(gp)) { log(`  – ${gp}: MR mandays skipped (GP not in Gram Setu yet)`); return; }
  const batch = todo.slice(0, lim); let got = 0, bad = 0, sample = false;
  log(`  ${gp}: reading mandays of ${batch.length} of ${todo.length} filled PBA MR(s)…`);
  await VBR.pool(batch, 3, async o => {
    try {
      const html = await (await fetch(o.link)).text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const r = parseMandays(doc);
      if (!sample) { sample = true; try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(path.join(CFG.dataDir, 'mr-page-sample.html'), html); } catch (e) {} }
      if (r && r.days > 0) { md.days[mdKey(o)] = { d: r.days, a: r.amt || 0, t: now }; got++; if (CFG.dry && got <= 5) log(`    ${o.code} MR ${o.mr}: ${r.days} days, ${r.workers} worker(s)` + (r.amt ? `, ₹${r.amt}` : ', no amount yet (Payment only not done)')); }
      else bad++;
    } catch (e) { bad++; }
  });
  saveMd();
  log(`  ${gp}: mandays read for ${got} MR` + (bad ? `, ${bad} not readable (page saved: data/mr-page-sample.html)` : '') + (todo.length > batch.length ? `, ${todo.length - batch.length} left for next run` : ''));
}

async function sendMrs(gp, p) {
  const r = await nodeFetch(TRK_URL.replace('iay_sync_gp', 'mr_report_sync'), { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: TRK_PUB },
    body: JSON.stringify({ p_key: CFG.key, p_jc_prefix: p.prefix, p_gp_name: gp, p_rows: p.rows, p_source: 'Raspberry Pi sync' }) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (r.status === 404) return { missing: true };                    // v220 SQL not run yet
  if (!r.ok) throw new Error((j && (j.message || j.hint)) || ('HTTP ' + r.status));
  return j || {};
}
async function send(gp, p) {
  const r = await nodeFetch(TRK_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: TRK_PUB },
    body: JSON.stringify({ p_key: CFG.key, p_jc_prefix: p.prefix, p_gp_name: gp, p_works: p.works, p_mrs: p.mrs, p_source: 'Raspberry Pi sync' }) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
  if (!r.ok) throw new Error((j && (j.message || j.hint)) || ('HTTP ' + r.status));
  return j;
}

// ---------------- morning message (ntfy) ----------------
const nfi = n => Number(n || 0).toLocaleString('en-IN');
const istNow = () => { const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()); const g = t => (p.find(x => x.type === t) || {}).value; return { date: `${g('year')}-${g('month')}-${g('day')}`, hm: `${g('hour')}:${g('minute')}` }; };
const fmtT = ts => ts ? new Date(ts).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
async function sendDigest() {
  const why = (where, e) => new Error(where + ': ' + (e.cause ? (e.cause.code || '') + ' ' + (e.cause.message || '') : e.message).trim());
  const r = await nodeFetch(TRK_URL.replace('iay_sync_gp', 'iay_sync_digest'), { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: TRK_PUB }, body: JSON.stringify({ p_key: CFG.key }) }).catch(e => { throw why('Tracker', e); });
  const d = await r.json().catch(() => null);
  if (!r.ok || !d) throw new Error((d && d.message) || 'digest HTTP ' + r.status);
  const today = String(d.today || '').split('-').reverse().join('/');
  let t = d.total || {}, top = '', last = d.last_update, oldest = d.oldest_update, name = '';
  if (CFG.digestGp) {                                    // only my GP
    const g = (d.gps || []).find(x => String(x.gp).toUpperCase() === CFG.digestGp);
    if (!g) throw new Error('DIGEST_GP “' + CFG.digestGp + '” not found in the Tracker data');
    t = g; last = oldest = g.last_update; name = g.gp + ' — ';
  } else top = (d.gps || []).filter(g => g.overdue + g.today > 0).slice(0, 4).map(g => `${g.gp} ${nfi(g.overdue + g.today)}`).join(' · ');
  const old = oldest && Date.now() - new Date(oldest).getTime() > 6 * 36e5;
  const msg = [
    `🔴 আগের pending (fill বাকি): ${nfi(t.overdue)}`,
    `🟠 আজ MR শেষ — আজ fill: ${nfi(t.today)}`,
    `🔵 কাল fill: ${nfi(t.tomorrow)}`,
    `🟡 Wagelist বাকি: ${nfi(t.wl)}`,
    `➕ ৫ দিনের মধ্যে পরের MR লাগবে: ${nfi(t.next_mr)}`,
    top ? `\nবেশি pending: ${top}` : '',
    `\nLast update: ${fmtT(last)}${old ? (CFG.digestGp ? ' ⚠ data পুরোনো' : ' ⚠ কিছু GP-র data পুরোনো (' + fmtT(oldest) + ')') : ''}`
  ].filter(Boolean).join('\n');
  const body = { topic: CFG.ntfyTopic, title: `${name}PBAY MR Summary — ${today}`, message: msg, tags: ['clipboard'], priority: 3 };
  if (CFG.publicUrl) { body.click = CFG.publicUrl; body.actions = [{ action: 'view', label: 'Report খুলুন', url: CFG.publicUrl }]; }
  const h = { 'Content-Type': 'application/json' }; if (CFG.ntfyToken) h.Authorization = 'Bearer ' + CFG.ntfyToken;
  const n = await nodeFetch(CFG.ntfyUrl, { method: 'POST', headers: h, body: JSON.stringify(body) }).catch(e => { throw why('ntfy (' + CFG.ntfyUrl + ')', e); });
  if (!n.ok) throw new Error('ntfy HTTP ' + n.status + ' ' + (await n.text()).slice(0, 120));
  log(`🔔 Morning summary sent to ntfy topic “${CFG.ntfyTopic}”`);
}
const DIGEST_FILE = () => path.join(CFG.dataDir, 'digest.json');
let digestDay = (() => { try { return JSON.parse(fs.readFileSync(DIGEST_FILE(), 'utf8')).day || ''; } catch (e) { return ''; } })();
async function digestTick() {
  if (!CFG.ntfyUrl || !CFG.key) return;
  const n = istNow(); if (n.hm < CFG.digestAt || digestDay === n.date) return;
  digestDay = n.date;                                    // once a day, even if sending fails
  try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(DIGEST_FILE(), JSON.stringify({ day: n.date })); } catch (e) {}
  try { await sendDigest(); } catch (e) { log('❌ Morning summary failed: ' + e.message); }
}

// ---------------- Work Register (once a day) ----------------
const zlib = require('zlib');
const REG_FILE = () => path.join(CFG.dataDir, 'register.json');
const reg = (() => { try { return JSON.parse(fs.readFileSync(REG_FILE(), 'utf8')); } catch (e) { return {}; } })();   // { day, dist, blk, last }
const saveReg = () => { try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(REG_FILE(), JSON.stringify(reg, null, 2)); } catch (e) {} };
const fyOfUrl = u => { const m = String(u).match(/fin_year=(\d{4})-(\d{4})/); return m ? m[1] + '-' + m[2].slice(2) : ''; };
async function registerRun() {
  const dist = CFG.regDist || reg.dist, blk = CFG.regBlock || reg.blk;
  if (!dist || !blk) throw new Error('District/Block not known yet — wait for one normal run, or set REGISTER_DISTRICT and REGISTER_BLOCK in .env');
  const gps = CFG.gps.length ? CFG.gps : await VBR.readR612(CFG.r612, { dist, blk }, { gpList: true });
  log(`📒 Work Register: reading R6.12 (all categories) for ${gps.length} GP…`);
  const out = { ok: [], failed: [] };
  for (const gp of gps) {
    try {
      const r = await VBR.readR612(CFG.r612, { dist, blk, gp }, { register: true });
      const rows = r.by[gp.toUpperCase()] || Object.values(r.by)[0] || [];
      const pc = {}; for (const x of rows) { const p = gpPrefix(x[0]); if (p) pc[p] = (pc[p] || 0) + 1; }
      const prefix = Object.keys(pc).sort((a, b) => pc[b] - pc[a])[0] || '';
      const mine = rows.filter(x => gpPrefix(x[0]) === prefix);
      if (!prefix || !mine.length) { log(`  – ${gp}: no works in R6.12`); continue; }
      const body = { v: 1, gp, prefix, fy: fyOfUrl(CFG.r612), upd: r.upd, at: new Date().toISOString(), fields: VBR.parseRegister.FIELDS, cols: r.cols, rows: mine };
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(body)));
      if (CFG.dry || !CFG.regUrl) {
        fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(path.join(CFG.dataDir, `register-${prefix}.json`), JSON.stringify(body, null, 1));
        log(`  (dry run) ${gp}: ${mine.length} works → data/register-${prefix}.json`);
      } else {
        const res = await nodeFetch(`${CFG.regUrl}/register?prefix=${encodeURIComponent(prefix)}`, { method: 'PUT', headers: { 'Content-Type': 'application/gzip', 'X-Register-Key': CFG.regKey }, body: gz });
        if (!res.ok) throw new Error('Worker ' + res.status + ' ' + (await res.text()).slice(0, 120));
        log(`  📒 ${gp}: ${mine.length} works sent (${Math.round(gz.length / 1024)} KB)`);
      }
      out.ok.push(gp);
    } catch (e) {
      log(`  ⚠ ${gp}: Work Register not sent (${e.message})`); out.failed.push({ gp, error: e.message });
      if (/ 401 | 403 /.test(' ' + e.message + ' ')) break;                 // wrong key: no point trying the other GPs
    }
    await new Promise(r => setTimeout(r, 3000));          // be gentle with the portal
  }
  reg.last = { at: new Date().toISOString(), ...out }; saveReg();
  log(`📒 Work Register done — ${out.ok.length} GP, ${out.failed.length} failed.`);
}
async function registerTick() {
  if (!CFG.regUrl || !CFG.regKey) return;
  const n = istNow(); if (n.hm < CFG.regAt || reg.day === n.date) return;
  reg.day = n.date; saveReg();                           // once a day, even if it fails
  try { await registerRun(); } catch (e) { log('❌ Work Register failed: ' + e.message); }
}

// ---------------- Payment reports → D1 (every PAY_EVERY_MIN in PAY_HOURS, plus one night run) ----------------
const PAY = require('./pay-reports.js');
const PAY_FILE = () => path.join(CFG.dataDir, 'pay.json');
const pay = (() => { try { return JSON.parse(fs.readFileSync(PAY_FILE(), 'utf8')); } catch (e) { return {}; } })();   // { lastAt, nightDay, last }
const savePay = () => { try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(PAY_FILE(), JSON.stringify(pay, null, 2)); } catch (e) {} };
async function payRun(done) {
  const dist = CFG.regDist || reg.dist, blk = CFG.regBlock || reg.blk;
  if (!dist || !blk) throw new Error('District/Block not known yet — wait for one normal run, or set REGISTER_DISTRICT and REGISTER_BLOCK in .env');
  let prefixes = null;                                   // PAY_GPS empty → only the GPs active in Gram Setu (SQL v249)
  if (!CFG.payGps.length && CFG.key) {
    try {
      const r = await nodeFetch(TRK_URL.replace('iay_sync_gp', 'pay_sync_gps'), { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: TRK_PUB }, body: JSON.stringify({ p_key: CFG.key }) });
      if (r.ok) { const j = await r.json(); if (Array.isArray(j) && j.length) prefixes = j; }
      else log(`  ⚠ Gram Setu GP list not read (HTTP ${r.status}${r.status === 404 ? ', SQL v249 not run yet' : ''}) — taking every GP of the block`);
    } catch (e) { log('  ⚠ Gram Setu GP list not read (' + e.message + ') — taking every GP of the block'); }
  }
  log(`💳 Payment reports (${done ? 'pending + paid' : 'pending'}) for ${CFG.payGps.length ? CFG.payGps.join(', ') : prefixes ? 'Gram Setu GPs ' + prefixes.join(', ') : 'every GP of ' + blk}…`);
  const run = PAY.makeRunner({ url: CFG.payUrl, key: CFG.payKey, mtUrl: CFG.mtUrl, ftoUrl: CFG.ftoUrl, delayUrl: CFG.delayUrl, gps: CFG.payGps, prefixes,
    dist, blk, maxRows: CFG.payMax, dry: CFG.dry || !CFG.payUrl, log, fetch: global.fetch, dataDir: CFG.dataDir,
    names: pay.names || null, blkCode: env('PAY_BLOCK_CODE'), txnGps: CFG.payTxnGps.length ? CFG.payTxnGps : null, txnSeen: pay.txn = pay.txn || {} });
  const out = await run({ done });
  if (CFG.dry || !CFG.payUrl) { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(path.join(CFG.dataDir, 'pay-dry.json'), JSON.stringify(out, null, 1)); log('  (dry run) result → data/pay-dry.json'); }
  if (out.names && Object.keys(out.names).length) pay.names = out.names;      // GP name → code, kept for runs where Muster Track fails
  pay.last = { at: out.at, done, errors: out.errors, mr: out.mr.length, fto: out.fto.length }; savePay();
  log(`💳 Payment reports done${out.errors.length ? ' — ' + out.errors.length + ' problem(s)' : ''}.`);
}
function inRange(spec) {
  const m = String(spec).match(/^(\d{1,2})-(\d{1,2})$/); if (!m) return true;
  const h = +new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }), a = +m[1], b = +m[2];
  return a <= b ? (h >= a && h <= b) : (h >= a || h <= b);
}
async function payTick() {
  if (!CFG.payOn || !CFG.payUrl || !CFG.payKey) return;
  const n = istNow();
  let done = false;
  if (n.hm >= CFG.payNightAt && n.hm < '06:00' && pay.nightDay !== n.date) { pay.nightDay = n.date; done = true; }
  else if (!inRange(CFG.payHours) || Date.now() - (pay.lastAt || 0) < (CFG.payEvery - 5) * 60000) return;
  pay.lastAt = Date.now(); savePay();                    // counts as a run even if it fails (portal stays unbothered)
  try { await payRun(done); } catch (e) { log('❌ Payment reports failed: ' + e.message); }
}

// ---------------- Today's NMMS PD of the block → D1 (every NMMS_EVERY_MIN in NMMS_HOURS) ----------------
const NMMS = require('./nmms-today.js');
let nmmsLast = 0;
async function nmmsRun() {
  const dist = CFG.regDist || reg.dist, blk = CFG.regBlock || reg.blk;
  if (!dist || !blk) throw new Error('District/Block not known yet — wait for one normal run, or set REGISTER_DISTRICT and REGISTER_BLOCK in .env');
  const blkCode = env('PAY_BLOCK_CODE') || (Object.values(pay.names || {})[0] || '').slice(0, 9);
  if (!blkCode && !CFG.dry) throw new Error('block code not known — set PAY_BLOCK_CODE (like WB-08-005) in .env, or let one payment run finish');
  const file = path.join(CFG.dataDir, 'nmms.json');
  let st = {}; try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {}
  const dry = CFG.dry || !CFG.payUrl;
  const run = NMMS.makeNmms({ url: CFG.payUrl, key: CFG.payKey, nmmsUrl: CFG.nmmsUrl, dist, blk, blkCode, dry, log, fetch: global.fetch,
    doneDays: new Set(st.blk === blkCode ? st.done || [] : []), allGps: Object.keys(pay.names || {}) });
  const out = await run();
  if (!dry) {                                            // older days are stored once; keep the last 14
    const done = [...new Set([...(st.blk === blkCode ? st.done || [] : []), ...out.stored])].sort().slice(-14);
    try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify({ blk: blkCode, done, last: out.latest, at: new Date().toISOString() })); } catch (e) {}
  }
  if (CFG.dry || !CFG.payUrl) { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(path.join(CFG.dataDir, 'nmms-dry.json'), JSON.stringify(out, null, 1)); log('  (dry run) result → data/nmms-dry.json'); }
}
async function nmmsTick() {
  if (!CFG.nmmsOn || !CFG.payUrl || !CFG.payKey || !inRange(CFG.nmmsHours)) return;
  if (Date.now() - nmmsLast < (CFG.nmmsEvery - 5) * 60000) return;
  nmmsLast = Date.now();
  try { await nmmsRun(); } catch (e) { log('❌ NMMS today failed: ' + e.message); }
}

// ---------------- one full run ----------------
const status = { lastStart: null, lastEnd: null, ok: [], failed: [], error: null };
function saveStatus() { try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(path.join(CFG.dataDir, 'status.json'), JSON.stringify(status, null, 2)); } catch (e) {} }

async function runOnce() {
  status.lastStart = new Date().toISOString(); status.ok = []; status.failed = []; status.error = null;
  log('▶ Reading portal reports' + (CFG.gps.length ? ' for ' + CFG.gps.join(', ') : ' (whole block)') + '…');
  const res = await VBR.run({ r42Url: CFG.r42, r44Url: CFG.r44, only: CFG.gps.length ? CFG.gps : null, log: m => log('  ' + m) });
  res.rows.forEach(liveStage);
  const blk = (String(res.block).match(/Block\s*:\s*(.+)$/i) || [])[1] || '';
  const dist = (String(res.block).match(/District\s*:\s*(.+?)\s+Block/i) || [])[1] || 'COOCHBEHAR';
  if (blk.trim() && (reg.dist !== dist.trim() || reg.blk !== blk.trim())) { reg.dist = dist.trim(); reg.blk = blk.trim(); saveReg(); }
  const gps = CFG.gps.length ? CFG.gps : res.order;
  for (const gp of gps) {
    // all works, MR-wise → Gram Setu Pipeline (does not stop the IAY step if it fails)
    try {
      try { await readDays(gp, res.rows); } catch (e) { log(`  ⚠ ${gp}: MR mandays not read (${e.message})`); }
      const mp = mrPayload(gp, res.rows);
      if (mp.prefix && mp.rows.length && !CFG.dry) {
        const r = await sendMrs(gp, mp);
        if (!r.missing && !r.skipped && !md.okGps.includes(gp)) { md.okGps.push(gp); saveMd(); }
        log(r.missing ? `  ⚠ ${gp}: Gram Setu v220 SQL not run yet — MR report not sent` : r.skipped ? `  – ${gp}: ${r.skipped}` : `  📡 ${gp}: Pipeline MR report sent (${r.mrs} MR)`);
      } else if (CFG.dry) log(`  (dry run) ${gp}: ${mp.rows.length} MR for Pipeline`);
    } catch (e) { log(`  ⚠ ${gp}: Pipeline MR report not sent (${e.message})`); }
    try {
      let meta = {}, emp = {};
      try { const r = await VBR.readR612(CFG.r612, { dist: dist.trim(), blk: blk.trim(), gp }); meta = r.by[gp] || r.by[gp.toUpperCase()] || {}; }
      catch (e) { log(`  ⚠ ${gp}: R6.12 not read (${e.message}) — mandays / Job Cards from last time are kept`); }
      if (CFG.emp[gp]) { try { const e = await VBR.readEmp(CFG.emp[gp]); if (e && e.works) emp = e.works; } catch (e) { log(`  ⚠ ${gp}: names not read (${e.message})`); } }
      const p = payload(iayWorks(gp, res.rows, meta, emp));
      if (!p.prefix || !p.works.length) { log(`  – ${gp}: no IAY works`); continue; }
      if (CFG.dry) { log(`  (dry run) ${gp}: ${p.works.length} works, ${p.mrs.length} MR`); status.ok.push(gp); continue; }
      const r = await send(gp, p);
      log(`  📡 ${gp}: Tracker updated (${r.works} works, ${r.mrs} MR)`); status.ok.push(gp);
    } catch (e) {
      log(`  ❌ ${gp}: ${e.message}`); status.failed.push({ gp, error: e.message });
      if (/BAD_KEY/.test(e.message)) throw new Error('Sync key is not valid — make a new key in the IAY Tracker and put it in .env');
    }
  }
  status.lastEnd = new Date().toISOString();
  log(`✔ Done — ${status.ok.length} GP sent, ${status.failed.length} failed.`);
}

function inHours() {
  const m = CFG.hours.match(/^(\d{1,2})-(\d{1,2})$/); if (!m) return true;
  const h = +new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false });
  const a = +m[1], b = +m[2];
  return a <= b ? (h >= a && h <= b) : (h >= a || h <= b);   // e.g. 6-0 = 06:00 till 00:59 (past midnight)
}
async function loop() {
  if (CFG.payNow) {                                      // --pay-now [--with-done] [--dry-run]
    if (!CFG.payUrl && !CFG.dry) { log('❌ REGISTER_URL (or PAY_URL) is empty in .env (add --dry-run to only save data/pay-dry.json)'); process.exit(1); }
    if (CFG.payUrl && !CFG.payKey && !CFG.dry) { log('❌ REGISTER_KEY (or PAY_KEY) is empty in .env'); process.exit(1); }
    try { await payRun(CFG.payDone); } catch (e) { log('❌ ' + e.message); process.exit(1); } return;
  }
  if (CFG.nmmsNow) {                                     // --nmms-now [--dry-run]
    if (!CFG.dry && (!CFG.payUrl || !CFG.payKey)) { log('❌ REGISTER_URL and REGISTER_KEY are needed in .env (or add --dry-run)'); process.exit(1); }
    try { await nmmsRun(); } catch (e) { log('❌ ' + e.message); process.exit(1); } return;
  }
  if (!CFG.key && !CFG.dry && !CFG.regNow) { log('❌ SYNC_KEY is missing. Put the key from IAY Tracker → “Tampermonkey live sync” in .env'); process.exit(1); }
  if (!/^iay_[0-9a-f]{48}$/.test(CFG.key) && !CFG.dry && !CFG.regNow) { log('❌ SYNC_KEY does not look right (it starts with iay_).'); process.exit(1); }
  if (CFG.regNow) {
    if (!CFG.regUrl && !CFG.dry) { log('❌ REGISTER_URL is empty in .env (add --dry-run to only save the file)'); process.exit(1); }
    if (CFG.regUrl && !CFG.regKey && !CFG.dry) { log('❌ REGISTER_KEY is empty in .env'); process.exit(1); }
    try { await registerRun(); } catch (e) { log('❌ ' + e.message); process.exit(1); } return;
  }
  if (CFG.digestNow) { if (!CFG.ntfyUrl) { log('❌ NTFY_URL is empty in .env'); process.exit(1); } try { await sendDigest(); } catch (e) { log('❌ ' + e.message); process.exit(1); } return; }
  if (CFG.ntfyUrl && !CFG.once) { setInterval(digestTick, 60000); log(`🔔 Morning summary at ${CFG.digestAt} → ${CFG.ntfyUrl}/${CFG.ntfyTopic}`); }
  if (CFG.regUrl) log(`📒 Work Register once a day after ${CFG.regAt}${CFG.regKey ? '' : ' — ⚠ REGISTER_KEY missing, so it is OFF'}`);
  if (CFG.nmmsOn && CFG.payUrl && CFG.payKey) log(`📱 NMMS today (block) every ${CFG.nmmsEvery} min in hours ${CFG.nmmsHours} IST`);
  if (CFG.payOn && CFG.payUrl && CFG.payKey) log(`💳 Payment reports every ${CFG.payEvery} min in hours ${CFG.payHours} IST + night run at ${CFG.payNightAt}`);
  log(`IAY Pi Sync started — every ${CFG.every} min, hours ${CFG.hours} IST, ${CFG.gps.length ? CFG.gps.join(', ') : 'whole block'}${CFG.dry ? ' (dry run)' : ''}`);
  for (;;) {
    if (CFG.once || inHours()) {
      try { await runOnce(); } catch (e) { status.error = e.message; log('❌ Run failed: ' + e.message); if (/Sync key/.test(e.message)) { saveStatus(); process.exit(1); } }
      saveStatus();
      if (!CFG.once) await registerTick();
    } else log('… outside active hours, waiting');
    if (!CFG.once) await payTick();
    if (!CFG.once) await nmmsTick();
    if (CFG.once) break;
    await new Promise(r => setTimeout(r, CFG.every * 60000));
  }
}
if (require.main === module) loop();
module.exports = { iayWorks, payload, mrPayload, phStatus, liveStage, sendDigest, parseMandays };
