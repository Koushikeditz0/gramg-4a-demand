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
  conc: Math.max(1, +env('PAGE_CONCURRENCY', '3') || 3),          // MR pages read at the same time (was 6: the portal cut connections)
  shrink: Math.min(0.9, Math.max(0.01, (+env('SHRINK_PCT', '5') || 5) / 100)),   // a GP whose work list got this much smaller is NOT sent
  allowShrink: /^(1|true|yes)$/i.test(env('ALLOW_SHRINK', '')),
  retry: Math.max(5, +env('RETRY_MIN', '10') || 10),              // minutes before GPs that failed to read are tried again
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
  muster: env('MUSTER_TRACK', 'off').toLowerCase() === 'on',   // 2026-12-26: off (kept failing); on = read it again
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
  nmmsNow: process.argv.includes('--nmms-now')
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
// Phase per MR (same rule as the Tampermonkey IAY report v2.0): an MR of more than 7 days (8+) starts a new phase,
// a shorter one (2, 3, 6, 7 days…) is added to the previous phase. Sent to the Tracker as "seq".
const PH_MIN = 8;   // more than 7 days (was 9 until 2026-12-15)
const spanOf = o => { const a = startOf(o), b = endOf(o); return a && b ? Math.round((b - a) / 864e5) + 1 : 16; };
function phaseNos(sorted) {
  let p = 0, cur = 0;
  return sorted.map(o => { const d = spanOf(o); if (!p || (d >= PH_MIN && cur >= PH_MIN)) { p++; cur = 0; } cur += d; return p; });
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
    const srt = w.mrs.slice().sort((a, b) => (startOf(a) - startOf(b)) || (+a.mr - +b.mr)), pn = phaseNos(srt);
    w.ph = srt.map((o, i) => ({ mr: o.mr, dates: o.dates, s: phStatus(o), wl: o.wlNo || '', wd: o.wlDate || '', p: pn[i] }));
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
    mrs: ws.flatMap(w => w.ph.map((p, i) => { const d = String(p.dates || '').split('--'); return { work_code: w.code, mr_no: String(p.mr), seq: String(p.p || i + 1), start_date: isoD(d[0]), end_date: isoD(d[1] || d[0]), status: p.s }; }))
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
      wl_date: o.wlDate || '', wl_no: o.wlNo || '' };
  }) };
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
  const run = PAY.makeRunner({ url: CFG.payUrl, key: CFG.payKey, muster: CFG.muster, mtUrl: CFG.mtUrl, ftoUrl: CFG.ftoUrl, delayUrl: CFG.delayUrl, gps: CFG.payGps, prefixes,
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
  // 2026-12-09: portal answered HTTP 401 to every report at night (02:12 / 02:50 runs) and the run counted as done → retry next tick
  const l = pay.last;
  if (l && l.at && Date.now() - new Date(l.at).getTime() < 3600e3 && !l.mr && !l.fto && (l.errors || []).some(x => /HTTP 401/.test(x))) {
    pay.lastAt = 0; if (done) pay.nightDay = ''; savePay(); log('💳 Portal said HTTP 401 for every report — will try again in the next round');
  }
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

// Wagelist No. already read from muster rolls (see vbr-core run): kept across runs in data/wl-cache.json
const WLC_FILE = () => path.join(CFG.dataDir, 'wl-cache.json');
const wlCache = (() => { try { return JSON.parse(fs.readFileSync(WLC_FILE(), 'utf8')); } catch (e) { return {}; } })();
// Works sent to the Tracker last time, per GP. A sync replaces the GP's work list, so a half-read portal (R6.12 / names failed) would delete works.
const WC_FILE = () => path.join(CFG.dataDir, 'works-count.json');
const lastWorks = (() => { try { return JSON.parse(fs.readFileSync(WC_FILE(), 'utf8')); } catch (e) { return {}; } })();
const saveWorks = () => { try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(WC_FILE(), JSON.stringify(lastWorks)); } catch (e) {} };
const saveWlc = () => { try { fs.mkdirSync(CFG.dataDir, { recursive: true }); fs.writeFileSync(WLC_FILE(), JSON.stringify(wlCache)); } catch (e) {} };
// GPs whose portal pages failed in the last run (portal 502/503): tried again after RETRY_MIN, not after a full hour
let retryGps = [];
async function runOnce(onlyGps) {
  status.lastStart = new Date().toISOString(); status.ok = []; status.failed = []; status.error = null;
  const only = onlyGps && onlyGps.length ? onlyGps : CFG.gps.length ? CFG.gps : null;
  log('▶ Reading portal reports' + (only ? ' for ' + only.join(', ') : ' (whole block)') + (onlyGps && onlyGps.length ? ' (retry)' : '') + '…');
  const res = await VBR.run({ r42Url: CFG.r42, r44Url: CFG.r44, only, log: m => log('  ' + m), wlCache, conc: CFG.conc });
  saveWlc();
  res.rows.forEach(liveStage);
  const blk = (String(res.block).match(/Block\s*:\s*(.+)$/i) || [])[1] || '';
  const dist = (String(res.block).match(/District\s*:\s*(.+?)\s+Block/i) || [])[1] || 'COOCHBEHAR';
  if (blk.trim() && (reg.dist !== dist.trim() || reg.blk !== blk.trim())) { reg.dist = dist.trim(); reg.blk = blk.trim(); saveReg(); }
  // a GP that could not be read is NOT sent (an empty send would wipe its MRs in the Tracker); its old data stays
  const skip = new Set((res.failed || []).map(f => f.gp));
  for (const f of res.failed || []) status.failed.push({ gp: f.gp, error: 'portal: ' + f.error });
  retryGps = [...skip];
  const gps = (only || res.order).filter(gp => !skip.has(gp));
  for (const gp of gps) {
    // all works, MR-wise → Gram Setu Pipeline (does not stop the IAY step if it fails)
    try {
      const mp = mrPayload(gp, res.rows);
      if (mp.prefix && mp.rows.length && !CFG.dry) {
        const r = await sendMrs(gp, mp);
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
      const prev = +lastWorks[gp] || 0;
      if (!CFG.allowShrink && prev && p.works.length < prev * (1 - CFG.shrink)) {
        log(`  ⛔ ${gp}: NOT sent — work list shrank ${prev} → ${p.works.length} (the portal was probably read only in part). Old data kept; will retry. If this is real, set ALLOW_SHRINK=1.`);
        status.failed.push({ gp, error: `work list shrank ${prev} → ${p.works.length}` }); retryGps.push(gp); continue;
      }
      const r = await send(gp, p);
      lastWorks[gp] = p.works.length; saveWorks();
      log(`  📡 ${gp}: Tracker updated (${r.works} works, ${r.mrs} MR)`); status.ok.push(gp);
    } catch (e) {
      log(`  ❌ ${gp}: ${e.message}`); status.failed.push({ gp, error: e.message });
      if (/BAD_KEY/.test(e.message)) throw new Error('Sync key is not valid — make a new key in the IAY Tracker and put it in .env');
    }
  }
  status.lastEnd = new Date().toISOString();
  log(`✔ Done — ${status.ok.length} GP sent, ${status.failed.length} failed.` + (retryGps.length ? ` Trying ${retryGps.join(', ')} again in ${CFG.retry} min.` : ''));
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
  let lastFull = 0, wholeFailed = false;
  for (;;) {
    if (CFG.once || inHours()) {
      try { await runOnce(); wholeFailed = false; } catch (e) { status.error = e.message; wholeFailed = true; log('❌ Run failed: ' + e.message + ` — trying again in ${CFG.retry} min`); if (/Sync key/.test(e.message)) { saveStatus(); process.exit(1); } }
      lastFull = Date.now();
      saveStatus();
      if (!CFG.once) await registerTick();
    } else log('… outside active hours, waiting');
    if (!CFG.once) await payTick();
    if (!CFG.once) await nmmsTick();
    if (CFG.once) break;
    // until the next full run: retry failed GPs (or a whole run that failed) every RETRY_MIN
    for (;;) {
      const left = lastFull + CFG.every * 60000 - Date.now();
      const again = (retryGps.length || wholeFailed) && inHours();
      if (!again || left <= CFG.retry * 60000) { if (left > 0) await new Promise(r => setTimeout(r, left)); break; }
      await new Promise(r => setTimeout(r, CFG.retry * 60000));
      if (wholeFailed) break;   // a whole run failed (block page): start a new full run now
      try { await runOnce(retryGps); } catch (e) { log('❌ Retry failed: ' + e.message); }
      saveStatus();
    }
  }
}
if (require.main === module) loop();
module.exports = { iayWorks, payload, mrPayload, phStatus, liveStage, sendDigest };
