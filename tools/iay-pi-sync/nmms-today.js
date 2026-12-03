// =====================================================================
// Today's NMMS person-days for the whole block → Cloudflare D1 (Worker gramg-photo POST /reports/nmms)
// Public report "NMMS Daily Attendance" (vbgramgrep, no login):
//   pick State → pick date → State list → District → Block → one row per Panchayat:
//   S No | Panchayat | Works | Muster rolls | Persondays; the block's muster-roll page gives each GP's works (code, MR, PD).
//   The last 8 days are kept too (an older day is read only once).
// The report lists only the places that have attendance that day (a GP with no attendance is missing = 0).
// Read-only. Nothing is written to Supabase.
// =====================================================================
'use strict';
const { formOf } = require('./pay-reports.js');

const NMMS_URL = 'https://vbgramgrep.dord.gov.in/vbgramg/NMMS_DailyAttendance.aspx?payload=IzziLNAymJchlcnPPacnsdQoI-ngHemmVBANi0W1zLOIojjaqznheXKmUrJz5koid96Il_lQ5mXgyt7BarQWJIoGc63C1lqjyk8OS8WvNlw';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const dec = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? m));
const strip = (s) => dec(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const num = (s) => +String(s || '').replace(/[^\d.-]/g, '') || 0;
const letters = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// every <tr> that has no table inside it → { t:[text], a:[href|null] }
function allRows(html) {
  const out = [];
  for (const m of String(html).matchAll(/<tr\b[\s\S]*?(?=<tr\b|<\/table>)/gi)) {
    if (/<table\b/i.test(m[0])) continue;
    const t = [], a = [];
    for (const c of m[0].matchAll(/<t([dh])\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)) {
      const inner = c[2].replace(/<\/t[dh]>\s*$/i, '');
      t.push(strip(inner));
      const h = inner.match(/<a\b[^>]*href\s*=\s*["']([^"']*)["']/i); a.push(h ? dec(h[1]) : null);
    }
    out.push({ t, a });
  }
  return out;
}
// one level of the report: S No | name | Works | Muster rolls | Persondays (Total row left out)
function parseLevel(html) {
  return allRows(html).filter(({ t }) => t.length >= 5 && /^\d+$/.test(t[0]) && !/^total$/i.test(t[1]) && !/^\d*$/.test(t[1]))
    .map(({ t, a }) => ({ name: t[1].toUpperCase(), works: num(t[2]), msrs: num(t[3]), pd: num(t[4]), link: a[1] || '', mlink: a[3] || '' }));
}
// muster-roll page: S No | District | Block | Panchayat | Work code | Muster roll | Persondays
const CODE = /\d{10}(?:\/[A-Z0-9]+){3,4}/i;
function parseMrs(html) {
  const out = [];
  for (const { t } of allRows(html)) {
    if (t.length < 7 || !/^\d+$/.test(t[0])) continue;
    const m = CODE.exec(t[4]); if (!m || !/^\d+$/.test(t[5])) continue;
    out.push({ gp: t[3].toUpperCase(), code: m[0].toUpperCase(), mr: t[5], pd: num(t[6]) });
  }
  return out;
}
// how many letters apart two names are (portal "Dasghara-II", report "DASHGHARA-II")
function dist(a, b) {
  const m = a.length, n = b.length; if (!m || !n) return m || n;
  let p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
  return p[n];
}
function best(list, name) {
  const k = letters(name), same = list.filter((x) => letters(x.name) === k);
  if (same.length) return same[0];
  // never mix "DINHATA-I" with "DINHATA-II" (only a spelling difference is allowed)
  const tail = (n) => (String(n).toUpperCase().match(/[-\s](I{1,3}|IV|V|VI{1,3})\s*$/) || [])[1] || '';
  return list.filter((x) => tail(x.name) === tail(name)).map((x) => ({ x, d: dist(letters(x.name), k) })).filter((o) => o.d <= 2).sort((a, b) => a.d - b.d).map((o) => o.x)[0] || null;
}
const selectName = (form, re) => Object.keys(form.sel).find((n) => re.test(n)) || '';
const dmyToIso = (s) => { const m = String(s).match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const todayDMY = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// o: { url, key, nmmsUrl, state, dist, blk, blkCode, dry, log, fetch, gap }
function makeNmms(o) {
  const gap = o.gap ?? 2000, log = o.log || console.log, jar = new Map();
  async function send(url, opts) {                        // keeps the ASP.NET session cookies, also those set on a redirect
    let method = opts.method || 'GET', body = opts.body;
    for (let hop = 0; hop < 6; hop++) {
      const headers = { 'Accept-Encoding': 'identity', ...(opts.headers || {}) };
      if (jar.size) headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
      const r = await o.fetch(url, { method, body, headers, redirect: 'manual' });
      const sc = r.headers && typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
      for (const c of sc) { const m = c.match(/^\s*([^=;\s]+)=([^;]*)/); if (m) jar.set(m[1], m[2]); }
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) return { r, url };
      try { await r.text(); } catch (e) {}
      url = new URL(to, url).href;
      if (r.status !== 307 && r.status !== 308) { method = 'GET'; body = undefined; }
    }
    throw new Error('too many redirects');
  }
  async function page(step, url, opts) {
    let last;
    for (let i = 1; i <= 3; i++) {
      try {
        const { r, url: at } = await send(url, opts || {});
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const html = await r.text(); await sleep(gap);
        return { html, url: at };
      } catch (e) {
        last = e; log(`    … NMMS ${step}: ${e.message}${i < 3 ? ', trying again' : ''}`);
        if (/^HTTP 4/.test(e.message)) break;
        await sleep(Math.max(gap, 4000) * i);
      }
    }
    throw new Error(step + ' — ' + last.message);
  }
  const post = (pg, fields, step) => {
    const form = formOf(pg.html, pg.url);
    return page(step, form.action, { method: 'POST', body: new URLSearchParams({ ...form.f, ...fields }).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: pg.url, Origin: new URL(form.action).origin } });
  };
  async function worker(body) {
    const r = await o.fetch(o.url + '/reports/nmms', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Register-Key': o.key }, body: JSON.stringify(body) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) {}
    if (!r.ok) throw new Error('Worker ' + r.status + ' ' + ((j && j.error) || t.slice(0, 100)));
    return j || {};
  }

  // ---- one reading of the report ----
  let withDates = null, dates = [];
  async function open() {
    let pg = await page('open report', o.nmmsUrl || NMMS_URL);
    let form = formOf(pg.html, pg.url);
    const nSt = selectName(form, /state/i);
    if (!nSt) throw new Error('NMMS report form not found (portal page changed?)');
    const code = o.stateCode || '32';
    const st = (form.sel[nSt] || []).find((x) => x.v === code || /WEST BENGAL/i.test(x.t));
    if (!st) throw new Error('West Bengal not in NMMS state list');
    pg = await post(pg, { [nSt]: st.v, __EVENTTARGET: nSt, __EVENTARGUMENT: '' }, 'pick state');
    form = formOf(pg.html, pg.url);
    const nDt = selectName(form, /attendance|date/i);
    dates = nDt ? (form.sel[nDt] || []).map((x) => x.v).filter((v) => /^\d{2}\/\d{2}\/\d{4}$/.test(v)) : [];
    if (!dates.length) throw new Error('NMMS report shows no dates');
    withDates = { pg, nDt };
  }
  // one day → { day, rows:[{name, works, msrs, pd, detail?:[[work_code, mr_no, pd]]}] }
  async function oneDay(dmy, withDetail) {
    const fields = { [withDates.nDt]: dmy, __EVENTTARGET: '', __EVENTARGUMENT: '' };
    const sub = (withDates.pg.html.match(/<input\b[^>]*type\s*=\s*["']submit["'][^>]*>/i) || [])[0];
    if (sub) { const n = (sub.match(/\sname\s*=\s*["']([^"']*)["']/i) || [])[1], v = (sub.match(/\svalue\s*=\s*["']([^"']*)["']/i) || [])[1]; if (n) fields[n] = v || 'Submit'; }
    let pg = await post(withDates.pg, fields, 'pick date ' + dmy);
    const out = { day: dmyToIso(dmy), rows: [] };
    let blkRow = null;
    // State → District → Block; a level without our place = no attendance there that day
    for (const [what, name] of [['state', o.state || 'WEST BENGAL'], ['district', o.dist], ['block', o.blk]]) {
      const c = best(parseLevel(pg.html).filter((x) => x.link), name);
      if (!c) return out;
      if (what === 'block') blkRow = c;
      pg = await page(dmy + ' open ' + what, new URL(c.link, pg.url).href, { headers: { Referer: pg.url } });
    }
    out.rows = parseLevel(pg.html).map(({ name, works, msrs, pd }) => ({ name, works, msrs, pd }));
    // the block's one muster-roll page: Panchayat · work code · MR no · PD → each GP's works
    if (withDetail && blkRow && blkRow.mlink) {
      try {
        const m = await page(dmy + ' muster rolls', new URL(blkRow.mlink, pg.url).href, { headers: { Referer: pg.url } });
        const list = parseMrs(m.html);
        for (const r of out.rows) {
          const mine = list.filter((x) => letters(x.gp) === letters(r.name));
          r.detail = mine.map((x) => [x.code, x.mr, x.pd]);
        }
        if (!list.length) log(`  ⚠ NMMS ${out.day}: muster roll page empty${/Access Denied/i.test(m.html) ? ' (Access Denied)' : ''}`);
      } catch (e) { log(`  ⚠ NMMS ${out.day}: muster roll page — ${e.message}`); }
    }
    return out;
  }

  // o.doneDays: Set of 'YYYY-MM-DD' already stored in full (older days are read only once)
  return async function run() {
    if (!o.dist || !o.blk) throw new Error('District/Block not known yet');
    await open();
    const t = todayDMY(), latest = dates.includes(t) ? t : dates[0];
    const res = [];
    const today = await oneDay(latest, true); today.latest = true; res.push(today);
    for (const d of dates.slice(0, 8)) {
      if (d === latest || (o.doneDays && o.doneDays.has(dmyToIso(d)))) continue;
      try { res.push(await oneDay(d, false)); } catch (e) { log(`  ⚠ NMMS ${dmyToIso(d)}: ${e.message}`); }
    }
    let all = (o.allGps || []).map((n) => String(n).toUpperCase()).filter(Boolean).slice(0, 100);   // every GP of the block (also those with 0 today)
    for (const r of res) {
      if (!o.dry && o.blkCode) await worker({ blk: o.blkCode, name: String(o.blk).toUpperCase(), all: all.length ? all : undefined, day: r.day, rows: r.rows.map((x) => [x.name, x.works, x.msrs, x.pd, x.detail ? JSON.stringify(x.detail) : null]) });
      all = [];
      log(`  📱 NMMS ${r.day}${r.latest && latest !== t ? ' (today not offered yet — latest day)' : ''}: ${r.rows.length} GP, ${r.rows.reduce((s, x) => s + x.pd, 0)} PD${o.dry || !o.blkCode ? ' (dry run)' : ''}`);
    }
    return { latest: dmyToIso(latest), today: latest === t, days: res, stored: res.filter((r) => !r.latest).map((r) => r.day) };
  };
}

module.exports = { makeNmms, parseLevel, parseMrs, allRows, best, NMMS_URL };
