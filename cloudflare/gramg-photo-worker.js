/* =====================================================================
   G RAM-G 4A List Builder: account copy photos on Cloudflare R2
   Cloudflare Worker "gramg-photo", R2 binding PHOTOS.

   Every request carries the user's Supabase login token
   (Authorization: Bearer ...). The Worker asks Supabase whether this user
   may touch the path (the same rule as the old Supabase bucket:
   public.account_photo_access → private.photo_access). No secret key is
   needed: the Supabase URL and publishable key below are public.

     PUT  /photo?path=<gp>/<user>/<file>.jpg   body = JPEG (max 600 KB)
     GET  /photo?path=...                      → the JPEG
     POST /delete   {"paths": [...]}           → {"deleted": n}
   Setu Talk photos (SQL v255) use the same /photo route: file name r2c….jpg.
   Setu Talk phone notifications (SQL v256): POST /push — see pushSend() below.
   Morning MR fill push (SQL v267): Cron Trigger "30,35 2 * * *" — see morningPush() below.

   Work Register (Report page 📒 tab), stored in the same R2 bucket under register/:
     PUT  /register?prefix=WB-08-005-014   from the Raspberry Pi, header X-Register-Key
          (= Worker secret REGISTER_KEY), body = gzipped JSON of R6.12 for that GP
     GET  /register?prefix=WB-08-005-014   from the Report page with the login token;
          allowed only when report_context lists that GP for this user

   Muster Roll search (Supervisor app, view only): GET /mr?a=works|rolls|roll ... — see mrSearch() below
   Passbook check (Admin → Account check): POST /passbook?path=... — Workers AI reads account no / IFSC / name, see readPassbook() below
   ===================================================================== */
const SUPABASE_URL = 'https://wbzybizfpdalpukfzefk.supabase.co';
const SUPABASE_KEY = 'sb_publishable_fCY9paYMNTyepXdI7YRhkw_2u85P7bn';
const MAX_BYTES = 614400;
const PATH_RE = /^\d{1,5}\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{1,80}\.jpg$/;
const PREFIX_RE = /^WB-\d{2}-\d{3}-\d{3}$/;
const REG_MAX = 8 * 1024 * 1024;

const CORS = {
  'Access-Control-Allow-Origin': '*',          // login token, not cookies: any origin is safe
  'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Register-Key',
  'Access-Control-Max-Age': '86400'
};
function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

// Ask Supabase (with the user's own token) whether this path is allowed.
async function allowed(token, path, mode) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/account_photo_access', {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_path: path, p_mode: mode })
  });
  if (r.status === 401) return 'login';
  if (!r.ok) return false;
  return (await r.json()) === true;
}

function sameText(a, b) {                     // compare without leaking how many characters matched
  a = String(a || ''); b = String(b || '');
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
// GPs this login may see in the Report page (same rule as the page itself)
async function reportPrefixes(token) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/report_context', {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '{}'
  });
  if (r.status === 401) return 'login';
  if (!r.ok) return [];
  const ctx = await r.json();
  return ((ctx && ctx.gps) || []).map((g) => g.jc_prefix).filter(Boolean);
}

/* ---------------------------------------------------------------------
   Payment reports in Cloudflare D1 (binding REPORTS = database gs_reports,
   tables in cloudflare/d1-reports-schema.sql). Nothing goes to Supabase.
   From the Pi (header X-Register-Key, same secret as Work Register):
     GET  /reports/keys?t=mr|fto&kind=pending|done|sent&prefix=WB-..   → {keys:[[k,h],...]}
     POST /reports/push   {t, kind, prefix, rows:[[k,h,...]], del:[k], total}   (max 300 rows+keys)
     POST /reports/snap   {t:'fto_blk'|'delay', blk:'WB-08-005', day:'YYYY-MM-DD', rows:[[gp_name, n...]]}
   From the Report page (login token; GP must be in report_context):
     GET  /reports/mr?prefix=   GET /reports/fto?prefix=   GET /reports/block?prefix=
   Today on NMMS: GET /reports/nmms?blk= (public, live from the portal, 5 min) · POST /reports/nmms (Pi key, optional) — see nmms() below
   --------------------------------------------------------------------- */
const RP = {
  mr: { table: 'mr_track', kinds: ['pending', 'done'],
    cols: ['work_code', 'mr_no', 'staff', 'rec', 'closure', 'fill', 'wl_date', 'wl_no', 'fto_no', 'fto_date', 'sign1', 'sign2', 'stage', 'stage_days'] },
  fto: { table: 'fto_list', kinds: ['sent'],
    cols: ['fto_date', 'head', 'txn', 'amt', 'txn_ok', 'amt_ok', 'txn_rej', 'amt_rej', 'amt_net', 'invalid'] }
};
const BLK = {
  fto_blk: { table: 'fto_block', cols: ['total', 's1_done', 's1_pend', 's2_done', 's2_pend', 'sent_fto', 'sent_txn', 'done_fto', 'done_txn',
    'part_fto', 'part_txn_ok', 'part_txn_pend', 'pend_fto', 'pend_txn', 'r_ok', 'r_invalid', 'r_rej', 'r_total'] },
  delay: { table: 'delay_block', cols: ['att_t1', 'mb_t4', 'wl_t5', 'sig1_t6', 'sig2_t7'] }
};
const BLK_RE = /^WB-\d{2}-\d{3}$/;
// FTO waiting for 1st / 2nd sign + worker-wise payment per FTO (2026-12-06). The Worker makes these tables itself.
//   Pi:   POST /reports/sign {prefix, rows:[[stage s1|s2, fto, head, sign_date, txn, amt]]}  — the GP's rows are replaced
//         POST /reports/ftox {prefix, fto, wl:[[wl, n, n_ok, amt_ok, n_rej, amt_rej, n_pend, amt_pend, last]], rej:[[k, jc, name, wl, amt, txn_date, status, reason]]}
//         — that FTO's rows are replaced (paid money one row per WL; only rejected / pending workers one by one)
//   Page: GET /reports/ftox?prefix= → { sign, wl, rej, at }
const FTOX = {
  sign: { table: 'fto_sign', cols: ['stage', 'fto', 'head', 'sign_date', 'txn', 'amt'] },
  wl: { table: 'fto_wl', cols: ['fto', 'wl', 'n', 'n_ok', 'amt_ok', 'n_rej', 'amt_rej', 'n_pend', 'amt_pend', 'last'] },
  rej: { table: 'fto_rej', cols: ['fto', 'k', 'jc', 'name', 'wl', 'amt', 'txn_date', 'status', 'reason'] }
};
const FTOX_SQL = [
  `CREATE TABLE IF NOT EXISTS fto_sign (prefix TEXT NOT NULL, stage TEXT NOT NULL, fto TEXT NOT NULL, head TEXT NOT NULL DEFAULT '',
    sign_date TEXT, txn INTEGER, amt REAL, at TEXT, PRIMARY KEY (prefix, stage, fto, head)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fto_wl (prefix TEXT NOT NULL, fto TEXT NOT NULL, wl TEXT NOT NULL, n INTEGER, n_ok INTEGER, amt_ok REAL,
    n_rej INTEGER, amt_rej REAL, n_pend INTEGER, amt_pend REAL, last TEXT, at TEXT, PRIMARY KEY (prefix, fto, wl)) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS fto_rej (prefix TEXT NOT NULL, fto TEXT NOT NULL, k TEXT NOT NULL, jc TEXT, name TEXT, wl TEXT, amt REAL,
    txn_date TEXT, status TEXT, reason TEXT, at TEXT, PRIMARY KEY (prefix, fto, k)) WITHOUT ROWID`
];
let ftoxReady = false;
async function ftoxTables(env) { if (ftoxReady) return; await env.REPORTS.batch(FTOX_SQL.map((q) => env.REPORTS.prepare(q))); ftoxReady = true; }
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const cell = (v) => v == null || v === '' ? null : typeof v === 'number' ? (isFinite(v) ? v : null) : String(v).slice(0, 300);
const utcDay = () => new Date().toISOString().slice(0, 10);

async function writeBudget(env, n) {          // stop before the D1 free limit (100,000 rows written per UTC day)
  const u = await env.REPORTS.prepare('SELECT w FROM usage_day WHERE day = ?').bind(utcDay()).first();
  return ((u && u.w) || 0) + n <= (+env.D1_WRITE_CAP || 80000);
}
async function runBatch(env, stmts) {
  if (!stmts.length) return 0;
  let w = 0;
  for (const x of await env.REPORTS.batch(stmts)) w += (x.meta && x.meta.rows_written) || 0;
  await env.REPORTS.prepare('INSERT INTO usage_day (day, w) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET w = w + excluded.w').bind(utcDay(), w).run();
  return w;
}
const stateStmt = (env, key, total) => env.REPORTS.prepare(
  'INSERT INTO sync_state (key, at, total) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at, total = excluded.total'
).bind(key, new Date().toISOString(), total == null ? null : +total || 0);

async function reports(req, env, url) {
  if (!env.REPORTS) return json({ error: 'NO_D1' }, 503);
  const route = url.pathname.slice('/reports/'.length);
  const q = (k) => url.searchParams.get(k) || '';

  // ---- Pi side ----
  // ---- Today's NMMS PD of a block (public data from the public NMMS report) ----
  if (route === 'nmms') return nmms(req, env, url);
  if (route === 'labour') return labour(req, env, url);

  if (route === 'keys' || route === 'push' || route === 'snap' || route === 'sign' || (route === 'ftox' && req.method === 'POST')) {
    if (!env.REGISTER_KEY) return json({ error: 'REGISTER_KEY_NOT_SET' }, 500);
    if (!sameText(req.headers.get('X-Register-Key'), env.REGISTER_KEY)) return json({ error: 'BAD_KEY' }, 403);

    if (route === 'keys' && req.method === 'GET') {
      const d = RP[q('t')];
      if (!d || !d.kinds.includes(q('kind')) || !PREFIX_RE.test(q('prefix'))) return json({ error: 'BAD_INPUT' }, 400);
      const r = await env.REPORTS.prepare(`SELECT k, h FROM ${d.table} WHERE prefix = ? AND kind = ?`).bind(q('prefix'), q('kind')).raw();
      return json({ keys: r });
    }
    if (req.method !== 'POST') return json({ error: 'NOT_FOUND' }, 404);
    const b = await req.json().catch(() => null);
    if (!b) return json({ error: 'BAD_JSON' }, 400);

    if (route === 'push') {
      const d = RP[b.t];
      if (!d || !d.kinds.includes(b.kind) || !PREFIX_RE.test(b.prefix || '')) return json({ error: 'BAD_INPUT' }, 400);
      const rows = Array.isArray(b.rows) ? b.rows : [], del = Array.isArray(b.del) ? b.del : [];
      if (rows.length + del.length > 300) return json({ error: 'TOO_MANY' }, 413);
      if (!(await writeBudget(env, rows.length + del.length + 1))) return json({ error: 'DAILY_WRITE_CAP' }, 429);
      const cols = ['prefix', 'kind', 'k', 'h', ...d.cols, 'at'];
      const up = env.REPORTS.prepare(`INSERT INTO ${d.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
        ON CONFLICT(prefix, kind, k) DO UPDATE SET ${cols.slice(3).map((c) => c + ' = excluded.' + c).join(', ')}`);
      const rm = env.REPORTS.prepare(`DELETE FROM ${d.table} WHERE prefix = ? AND kind = ? AND k = ?`);
      const at = new Date().toISOString(), stmts = [];
      for (const r of rows) if (Array.isArray(r) && r.length === d.cols.length + 2 && r[0]) stmts.push(up.bind(b.prefix, b.kind, ...r.map(cell), at));
      for (const k of del) if (k) stmts.push(rm.bind(b.prefix, b.kind, String(k).slice(0, 300)));
      if (b.total != null) stmts.push(stateStmt(env, `${b.t}:${b.kind}:${b.prefix}`, b.total));
      const w = await runBatch(env, stmts);
      return json({ ok: true, up: rows.length, del: del.length, w });
    }
    if (route === 'sign' || route === 'ftox') {
      if (!PREFIX_RE.test(b.prefix || '')) return json({ error: 'BAD_INPUT' }, 400);
      await ftoxTables(env);
      const db = env.REPORTS, at = new Date().toISOString(), stmts = [];
      const ins = (d, row) => db.prepare(`INSERT OR REPLACE INTO ${d.table} (prefix, ${d.cols.join(', ')}, at) VALUES (?, ${d.cols.map(() => '?').join(', ')}, ?)`).bind(b.prefix, ...row.map(cell), at);
      if (route === 'sign') {
        const rows = (Array.isArray(b.rows) ? b.rows : []).filter((r) => Array.isArray(r) && r.length === 6 && /^s[12]$/.test(r[0]) && r[1]).slice(0, 300);
        if (!(await writeBudget(env, rows.length * 2 + 20))) return json({ error: 'DAILY_WRITE_CAP' }, 429);
        stmts.push(db.prepare('DELETE FROM fto_sign WHERE prefix = ?').bind(b.prefix));
        for (const r of rows) stmts.push(ins(FTOX.sign, [r[0], r[1], r[2] || '', ...r.slice(3)]));
        stmts.push(stateStmt(env, 'sign:' + b.prefix, rows.length));
      } else {
        const fto = String(b.fto || '').slice(0, 60);
        if (!fto) return json({ error: 'BAD_INPUT' }, 400);
        const wl = (Array.isArray(b.wl) ? b.wl : []).filter((r) => Array.isArray(r) && r.length === 9 && r[0]).slice(0, 500);
        const rej = (Array.isArray(b.rej) ? b.rej : []).filter((r) => Array.isArray(r) && r.length === 8 && r[0]).slice(0, 300);
        if (!(await writeBudget(env, (wl.length + rej.length) * 2 + 20))) return json({ error: 'DAILY_WRITE_CAP' }, 429);
        stmts.push(db.prepare('DELETE FROM fto_wl WHERE prefix = ? AND fto = ?').bind(b.prefix, fto));
        stmts.push(db.prepare('DELETE FROM fto_rej WHERE prefix = ? AND fto = ?').bind(b.prefix, fto));
        for (const r of wl) stmts.push(ins(FTOX.wl, [fto, ...r]));
        for (const r of rej) stmts.push(ins(FTOX.rej, [fto, ...r]));
        stmts.push(stateStmt(env, 'ftox:' + b.prefix, null));
      }
      const w = await runBatch(env, stmts);
      return json({ ok: true, w });
    }
    if (route === 'snap') {
      const d = BLK[b.t];
      if (!d || !BLK_RE.test(b.blk || '') || !DAY_RE.test(b.day || '')) return json({ error: 'BAD_INPUT' }, 400);
      const rows = (Array.isArray(b.rows) ? b.rows : []).filter((r) => Array.isArray(r) && r.length === d.cols.length + 1 && r[0]).slice(0, 100);
      if (!(await writeBudget(env, rows.length + 1))) return json({ error: 'DAILY_WRITE_CAP' }, 429);
      const cols = ['blk', 'day', 'gp_name', ...d.cols, 'at'];
      const up = env.REPORTS.prepare(`INSERT INTO ${d.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})
        ON CONFLICT(blk, day, gp_name) DO UPDATE SET ${cols.slice(3).map((c) => c + ' = excluded.' + c).join(', ')}`);
      const at = new Date().toISOString();
      const stmts = rows.map((r) => up.bind(b.blk, b.day, String(r[0]).slice(0, 80), ...r.slice(1).map((v) => +v || 0), at));
      stmts.push(stateStmt(env, `${b.t}:${b.blk}`, rows.length));
      const w = await runBatch(env, stmts);
      return json({ ok: true, rows: rows.length, w });
    }
    return json({ error: 'NOT_FOUND' }, 404);
  }

  // ---- Report page side (login token) ----
  if (req.method !== 'GET') return json({ error: 'NOT_FOUND' }, 404);
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'NOT_LOGGED_IN' }, 401);
  const prefix = q('prefix');
  if (!PREFIX_RE.test(prefix)) return json({ error: 'BAD_PREFIX' }, 400);
  const ok = await reportPrefixes(token);
  if (ok === 'login') return json({ error: 'JWT expired' }, 401);
  if (!ok.includes(prefix)) return json({ error: 'NOT_AUTHORIZED' }, 403);
  const db = env.REPORTS, hdr = { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60' };
  const states = async (keys) => {
    const r = await db.prepare(`SELECT key, at, total FROM sync_state WHERE key IN (${keys.map(() => '?').join(', ')})`).bind(...keys).all();
    const o = {}; for (const x of r.results || []) o[x.key.split(':').slice(0, -1).join(':')] = { at: x.at, total: x.total }; return o;
  };

  if (route === 'mr' || route === 'fto') {
    const d = RP[route];
    const rows = await db.prepare(`SELECT kind, k, ${d.cols.join(', ')} FROM ${d.table} WHERE prefix = ?`).bind(prefix).raw();
    const st = await states(d.kinds.map((k) => `${route}:${k}:${prefix}`));
    return new Response(JSON.stringify({ fields: ['kind', 'k', ...d.cols], rows, at: st }), { headers: hdr });
  }
  if (route === 'ftox') {
    await ftoxTables(env);
    const out = {};
    for (const x of ['sign', 'wl', 'rej']) {
      const d = FTOX[x];
      out[x] = { fields: d.cols, rows: await db.prepare(`SELECT ${d.cols.join(', ')} FROM ${d.table} WHERE prefix = ?`).bind(prefix).raw() };
    }
    out.at = await states(['sign:' + prefix, 'ftox:' + prefix]);
    return new Response(JSON.stringify(out), { headers: hdr });
  }
  if (route === 'block') {
    const blk = prefix.slice(0, 9), out = { blk };
    for (const t of ['fto_blk', 'delay']) {
      const d = BLK[t];
      const last = await db.prepare(`SELECT max(day) AS day FROM ${d.table} WHERE blk = ?`).bind(blk).first();
      const day = last && last.day;
      const rows = day ? await db.prepare(`SELECT gp_name, ${d.cols.join(', ')} FROM ${d.table} WHERE blk = ? AND day = ? ORDER BY gp_name`).bind(blk, day).raw() : [];
      const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
      const trend = await db.prepare(`SELECT day, ${d.cols.map((c) => 'sum(' + c + ')').join(', ')} FROM ${d.table} WHERE blk = ? AND day >= ? GROUP BY day ORDER BY day`).bind(blk, from).raw();
      out[t] = { day, fields: ['gp_name', ...d.cols], rows, trend };
      if (t === 'fto_blk' && day) {   // 2026-12-06: same rows ~7 days back, for "paid in the last 7 days" (Admin Pipeline)
        const back = new Date(Date.parse(day + 'T00:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
        const wd = await db.prepare(`SELECT max(day) AS day FROM ${d.table} WHERE blk = ? AND day <= ?`).bind(blk, back).first();
        if (wd && wd.day) out[t].week = { day: wd.day, rows: await db.prepare(`SELECT gp_name, ${d.cols.join(', ')} FROM ${d.table} WHERE blk = ? AND day = ?`).bind(blk, wd.day).raw() };
      }
    }
    out.at = await states(['fto_blk:' + blk, 'delay:' + blk]);
    return new Response(JSON.stringify(out), { headers: hdr });
  }
  return json({ error: 'NOT_FOUND' }, 404);
}

/* Today on NMMS (block). Pi: POST /reports/nmms (X-Register-Key) {blk, name, all?:[gp_name], day, rows:[[gp_name, works, msrs, pd, detail_json|null]]}
   — the day's rows are replaced. Page (no login, the figures are public on the portal):
   GET /reports/nmms?blk=WB-08-005 (reads the portal itself when the last reading is > 5 min old; &live=0 = only D1) → { day, at, fields, rows (latest day, with detail), days:[[day, gp_name, pd, msrs, works]] (8 days) } */
const NMMS_SQL = `CREATE TABLE IF NOT EXISTS nmms_block (blk TEXT NOT NULL, day TEXT NOT NULL, gp_name TEXT NOT NULL,
  works INTEGER, msrs INTEGER, pd REAL, detail TEXT, at TEXT, PRIMARY KEY (blk, day, gp_name)) WITHOUT ROWID`;
// every table the NMMS card needs, made here if the schema file was never run in this D1 database
async function nmmsTables(env) {
  await env.REPORTS.batch([
    env.REPORTS.prepare(NMMS_SQL),
    env.REPORTS.prepare('CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, at TEXT, total INTEGER) WITHOUT ROWID'),
    env.REPORTS.prepare('CREATE TABLE IF NOT EXISTS usage_day (day TEXT PRIMARY KEY, w INTEGER) WITHOUT ROWID'),
    env.REPORTS.prepare('CREATE TABLE IF NOT EXISTS nmms_meta (blk TEXT PRIMARY KEY, name TEXT) WITHOUT ROWID')
  ]);
}
async function saveDay(env, b) {
  const db = env.REPORTS;
  await nmmsTables(env);
  const rows = (Array.isArray(b.rows) ? b.rows : []).filter((r) => Array.isArray(r) && r[0]).slice(0, 100);
  if (!(await writeBudget(env, rows.length * 2 + 2))) return { error: 'DAILY_WRITE_CAP' };
  await db.prepare(NMMS_SQL).run();
  const at = new Date().toISOString();
  const up = db.prepare('INSERT OR REPLACE INTO nmms_block (blk, day, gp_name, works, msrs, pd, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const stmts = [db.prepare('DELETE FROM nmms_block WHERE blk = ? AND day = ?').bind(b.blk, b.day)];
  for (const r of rows) stmts.push(up.bind(b.blk, b.day, String(r[0]).slice(0, 80), +r[1] || 0, +r[2] || 0, +r[3] || 0,
    r[4] == null ? null : String(r[4]).slice(0, 60000), at));
  stmts.push(stateStmt(env, 'nmms:' + b.blk, rows.length));
  if (b.name) { await db.prepare('CREATE TABLE IF NOT EXISTS nmms_meta (blk TEXT PRIMARY KEY, name TEXT) WITHOUT ROWID').run();
    stmts.push(db.prepare('INSERT OR REPLACE INTO nmms_meta (blk, name) VALUES (?, ?)').bind(b.blk, String(b.name).slice(0, 60))); }
  if (Array.isArray(b.all) && b.all.length) {          // every GP of the block, so the page can show 0 for GPs not on NMMS today
    await db.prepare('CREATE TABLE IF NOT EXISTS nmms_gps (blk TEXT NOT NULL, gp_name TEXT NOT NULL, PRIMARY KEY (blk, gp_name)) WITHOUT ROWID').run();
    const ins = db.prepare('INSERT OR IGNORE INTO nmms_gps (blk, gp_name) VALUES (?, ?)');
    for (const n of b.all.slice(0, 100)) if (n) stmts.push(ins.bind(b.blk, String(n).slice(0, 80)));
  }
  const w = await runBatch(env, stmts);
  return { rows: rows.length, w };
}

/* ---- Live: when the page asks and the last reading is older than 5 minutes, the Worker reads the public
   NMMS Daily Attendance report itself (Cloudflare Mumbai can open it; tested 2026-12-03), saves it in D1 and answers.
   State → date → State → District → Block (matched by the code in the link, else by name) → one row per GP,
   plus the block's one muster-roll page (work code, MR no, PD). Older days are filled in a few at a time. ---- */
const NMMS_URL = 'https://vbgramgrep.dord.gov.in/vbgramg/NMMS_DailyAttendance.aspx?payload=IzziLNAymJchlcnPPacnsdQoI-ngHemmVBANi0W1zLOIojjaqznheXKmUrJz5koid96Il_lQ5mXgyt7BarQWJIoGc63C1lqjyk8OS8WvNlw';
const LIVE_MS = 5 * 60000;
// the report's links carry no codes (payload=…), so district / block are found by name. Known blocks here;
// others can pass &dn=&bn= once (the block name is then kept in nmms_meta).
const NMMS_NAMES = { 'WB-08-005': { dist: 'COOCH BEHAR', blk: 'DINHATA-I' } };
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
const hdec = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) =>
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ENT[e.toLowerCase()] ?? m));
const hstrip = (s) => hdec(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const hattr = (tag, n) => { const m = tag.match(new RegExp('\\s' + n + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i')); return m ? hdec(m[1] ?? m[2]) : null; };
const hnum = (s) => +String(s || '').replace(/[^\d.-]/g, '') || 0;
const hletters = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function hform(html, base) {
  const f = {}, sel = {};
  for (const m of html.matchAll(/<input\b[^>]*>/gi)) {
    const t = m[0], name = hattr(t, 'name'); if (!name) continue;
    const type = (hattr(t, 'type') || 'text').toLowerCase();
    if (type === 'hidden' || type === 'text') f[name] = hattr(t, 'value') || '';
    else if ((type === 'radio' || type === 'checkbox') && /\schecked\b/i.test(t)) f[name] = hattr(t, 'value') || 'on';
    else if (type === 'submit' && !f.__submit) f.__submit = [name, hattr(t, 'value') || 'Submit'];
  }
  for (const m of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi)) {
    const name = hattr(m[1], 'name'); if (!name) continue;
    const opts = [...m[2].matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/gi)].map((o) => ({ v: hattr(o[1], 'value') || '', t: hstrip(o[2]), on: /\sselected\b/i.test(o[1]) }));
    sel[name] = opts; f[name] = (opts.find((o) => o.on) || opts[0] || {}).v || '';
  }
  const sub = f.__submit; delete f.__submit;
  const fm = html.match(/<form\b[^>]*\saction\s*=\s*"([^"]*)"/i);
  return { f, sel, sub, action: fm ? new URL(hdec(fm[1]), base).href : base };
}
function hrows(html) {                                   // every <tr> without a table inside → { t:[text], a:[href] }
  const out = [];
  for (const m of String(html).matchAll(/<tr\b[\s\S]*?(?=<tr\b|<\/table>)/gi)) {
    if (/<table\b/i.test(m[0])) continue;
    const t = [], a = [];
    for (const c of m[0].matchAll(/<t([dh])\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)) {
      const inner = c[2].replace(/<\/t[dh]>\s*$/i, '');
      t.push(hstrip(inner)); const h = inner.match(/<a\b[^>]*href\s*=\s*["']([^"']*)["']/i); a.push(h ? hdec(h[1]) : '');
    }
    out.push({ t, a });
  }
  return out;
}
const hlevel = (html) => hrows(html).filter(({ t }) => t.length >= 5 && /^\d+$/.test(t[0]) && !/^total$/i.test(t[1]) && !/^\d*$/.test(t[1]))
  .map(({ t, a }) => ({ name: t[1].toUpperCase(), works: hnum(t[2]), msrs: hnum(t[3]), pd: hnum(t[4]), link: a[1] || '', mlink: a[3] || '' }));
const WCODE = /\d{10}(?:\/[A-Z0-9]+){3,4}/i;
function hmrs(html) {
  const out = [];
  for (const { t } of hrows(html)) {
    if (t.length < 7 || !/^\d+$/.test(t[0])) continue;
    const m = WCODE.exec(t[4]); if (!m || !/^\d+$/.test(t[5])) continue;
    out.push({ gp: t[3].toUpperCase(), code: m[0].toUpperCase(), mr: t[5], pd: hnum(t[6]) });
  }
  return out;
}
// the row of this place: a link carrying its code (district 3208 / block 3208005), else the same name
function hpick(list, code, name) {
  const re = code ? new RegExp('(?:^|[=&_])' + code + '(?:$|[&#])') : null;
  const k = hletters(name);
  return (re && list.find((x) => x.link && re.test(x.link))) || (k && list.find((x) => x.link && hletters(x.name) === k)) || null;
}
const isoDmy = (s) => { const m = String(s).match(/^(\d{2})\/(\d{2})\/(\d{4})$/); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };

function nmmsClient() {
  const jar = new Map();
  async function get(url, opts = {}) {
    let method = opts.method || 'GET', body = opts.body;
    for (let hop = 0; hop < 6; hop++) {
      const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', Accept: 'text/html', 'Accept-Encoding': 'identity', ...(opts.headers || {}) };
      if (jar.size) headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
      let r = await fetch(url, { method, body, headers, redirect: 'manual' });
      // portal sometimes refuses Cloudflare for a while (401 seen 2026-12-04 and 2026-12-10): wait a moment and try once more
      if ([401, 403, 429, 502, 503].includes(r.status)) { await r.text().catch(() => ''); await new Promise((ok) => setTimeout(ok, 1500));
        r = await fetch(url, { method, body, headers, redirect: 'manual' }); }
      const sc = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
      for (const c of sc) { const m = c.match(/^\s*([^=;\s]+)=([^;]*)/); if (m) jar.set(m[1], m[2]); }
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) {
        if (!r.ok) { const t = hstrip(await r.text().catch(() => '')).slice(0, 80), sv = r.headers.get('server') || '';
          throw new Error('portal HTTP ' + r.status + (sv ? ' [' + sv + ']' : '') + (t ? ' ' + t : '')); }
        return { html: await r.text(), url };
      }
      await r.text(); url = new URL(to, url).href;
      if (r.status !== 307 && r.status !== 308) { method = 'GET'; body = undefined; }
    }
    throw new Error('too many redirects');
  }
  const post = (pg, fields) => { const f = hform(pg.html, pg.url);
    return get(f.action, { method: 'POST', body: new URLSearchParams({ ...f.f, ...fields }).toString(),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: pg.url, Origin: new URL(f.action).origin } }); };
  return { get, post };
}
async function nmmsRead(blk, names, wantDays, trace) {
  const tr = (x) => { if (trace) trace.push(x); };
  const peek = (p) => ({ url: p.url.replace(/payload=[^&]+/, 'payload=…').slice(0, 160), text: hstrip(p.html).slice(0, 500),
    links: [...p.html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 12).map((m) => hstrip(m[2]).slice(0, 30) + ' → ' + hdec(m[1]).slice(0, 120)),
    selects: Object.fromEntries(Object.entries(hform(p.html, p.url).sel).map(([k, v]) => [k, v.length + ' options, e.g. ' + v.slice(0, 3).map((o) => o.v + '=' + o.t).join(' | ')])) });
  // blk WB-08-005 → state 32, district 3208, block 3208005
  const [, d2, b3] = blk.match(/^WB-(\d{2})-(\d{3})$/), dCode = '32' + d2, bCode = dCode + b3;
  const c = nmmsClient();
  let pg = await c.get(NMMS_URL), f = hform(pg.html, pg.url);
  const nSt = Object.keys(f.sel).find((n) => /state/i.test(n));
  if (!nSt) throw new Error('NMMS form not found');
  const st = f.sel[nSt].find((x) => x.v === '32' || /WEST BENGAL/i.test(x.t)); if (!st) throw new Error('West Bengal not in list');
  pg = await c.post(pg, { [nSt]: st.v, __EVENTTARGET: nSt, __EVENTARGUMENT: '' }); f = hform(pg.html, pg.url);
  tr({ step: 'state picked', submit: f.sub, ...peek(pg) });
  const nDt = Object.keys(f.sel).find((n) => /attendance|date/i.test(n));
  const dates = nDt ? f.sel[nDt].map((x) => x.v).filter((v) => /^\d{2}\/\d{2}\/\d{4}$/.test(v)) : [];
  if (!dates.length) throw new Error('NMMS shows no dates');
  const withDates = pg, out = { dates: dates.slice(0, 8).map(isoDmy), days: [] };
  for (const want of wantDays(out.dates)) {
    const dmy = dates[out.dates.indexOf(want.day)];
    const fields = { [nDt]: dmy, __EVENTTARGET: '', __EVENTARGUMENT: '' }; if (f.sub) fields[f.sub[0]] = f.sub[1];
    let p = await c.post(withDates, fields), blkRow = null, ok = true;
    tr({ step: 'date ' + dmy + ' posted', fields: Object.keys(fields), ...peek(p) });
    for (const [what, code, name] of [['state', '32', 'WEST BENGAL'], ['district', dCode, names.dist], ['block', bCode, names.blk]]) {
      const lv = hlevel(p.html), x = hpick(lv, code, name);
      tr({ step: what + ' level', looking: code + ' / ' + (name || ''), rows: lv.slice(0, 20).map((r) => r.name + ' (' + r.pd + ') → ' + r.link.slice(0, 120)), found: x ? x.name : null });
      if (!x) { ok = false; tr({ step: what + ' not found', ...peek(p) }); break; }
      if (what === 'block') { blkRow = x; out.block = x.name; }
      p = await c.get(new URL(x.link, p.url).href, { headers: { Referer: p.url } });
    }
    if (!ok) { out.missing = (out.missing || []).concat(want.day); continue; }   // not on the report that day (or name not matched): save nothing
    const day = { day: want.day, rows: ok ? hlevel(p.html).map(({ name, works, msrs, pd }) => ({ name, works, msrs, pd })) : [] };
    if (ok && want.detail && blkRow && blkRow.mlink) {
      try {
        const m = await c.get(new URL(blkRow.mlink, p.url).href, { headers: { Referer: p.url } }), list = hmrs(m.html);
        for (const r of day.rows) r.detail = list.filter((x) => hletters(x.gp) === hletters(r.name)).map((x) => [x.code, x.mr, x.pd]);
      } catch (e) {}
    }
    out.days.push(day);
  }
  return out;
}
async function nmmsLive(env, blk, force, hint) {
  const db = env.REPORTS;
  await nmmsTables(env);
  const st = await db.prepare('SELECT key, at FROM sync_state WHERE key IN (?, ?)').bind('nmms:' + blk, 'nmmslock:' + blk).all();
  const at = {}; for (const x of st.results || []) at[x.key.split(':')[0]] = Date.parse(x.at) || 0;
  if (!force && Date.now() - (at.nmms || 0) < LIVE_MS) return null;           // fresh enough
  if (Date.now() - (at.nmmslock || 0) < 45000) return null;                    // someone else is reading right now
  await stateStmt(env, 'nmmslock:' + blk, null).run();
  let meta = null; try { meta = await db.prepare('SELECT name FROM nmms_meta WHERE blk = ?').bind(blk).first(); } catch (e) {}
  const have = new Set((await db.prepare('SELECT DISTINCT day FROM nmms_block WHERE blk = ?').bind(blk).raw()).map((r) => r[0]));
  const known = NMMS_NAMES[blk] || {};
  const res = await nmmsRead(blk, { dist: hint.dn || known.dist, blk: hint.bn || known.blk || (meta && meta.name) }, (dates) => {
    const list = [{ day: dates[0], detail: true }];                           // newest day, with works
    for (const d of dates.slice(1)) if (!have.has(d) && list.length < 3) list.push({ day: d });   // 2 missing older days per reading
    return list;
  });
  const newest = res.dates[0], gotNewest = res.days.some((d) => d.day === newest);
  if (!gotNewest) {
    // Early morning the newest date is on the list but this block has no attendance yet.
    // If the block was read before (names are right), just remember "checked, not yet"; otherwise it is a real error.
    if (!have.size && !res.days.length) throw new Error('block not found on the NMMS report for ' + newest + ' (district/block name?)');
    await db.batch([stateStmt(env, 'nmms:' + blk, null), stateStmt(env, 'nmmsnone:' + blk, +newest.replace(/-/g, ''))]);
  } else await stateStmt(env, 'nmmsnone:' + blk, 0).run();
  for (const d of res.days) {
    await saveDay(env, { blk, name: res.block, day: d.day, rows: d.rows.map((x) => [x.name, x.works, x.msrs, x.pd, x.detail ? JSON.stringify(x.detail) : null]) });
  }
  return res;
}
async function nmms(req, env, url) {
  const db = env.REPORTS;
  if (req.method === 'POST') {
    if (!env.REGISTER_KEY) return json({ error: 'REGISTER_KEY_NOT_SET' }, 500);
    if (!sameText(req.headers.get('X-Register-Key'), env.REGISTER_KEY)) return json({ error: 'BAD_KEY' }, 403);
    const b = await req.json().catch(() => null);
    if (!b || !BLK_RE.test(b.blk || '') || !DAY_RE.test(b.day || '')) return json({ error: 'BAD_INPUT' }, 400);
    const r = await saveDay(env, b);
    if (r.error) return json(r, 429);
    return json({ ok: true, ...r });
  }
  if (req.method !== 'GET') return json({ error: 'NOT_FOUND' }, 404);
  const blk = url.searchParams.get('blk') || '';
  if (!BLK_RE.test(blk)) return json({ error: 'BAD_BLOCK' }, 400);
  const hdr = { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' };
  if (url.searchParams.get('debug') === '1') {         // what the live reader sees, step by step (nothing saved)
    const trace = [];
    try { await nmmsRead(blk, { dist: url.searchParams.get('dn') || (NMMS_NAMES[blk] || {}).dist || '', blk: url.searchParams.get('bn') || (NMMS_NAMES[blk] || {}).blk || '' }, (d) => [{ day: d[0], detail: false }], trace); }
    catch (e) { trace.push({ error: String(e && e.message || e) }); }
    return new Response(JSON.stringify(trace, null, 1), { headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  let liveErr = null;
  if (url.searchParams.get('live') !== '0') {
    try { await nmmsLive(env, blk, url.searchParams.get('force') === '1', { dn: url.searchParams.get('dn') || '', bn: url.searchParams.get('bn') || '' }); } catch (e) { liveErr = String(e && e.message || e).slice(0, 200); }
  }
  let last;
  try { last = await db.prepare('SELECT max(day) AS day FROM nmms_block WHERE blk = ?').bind(blk).first(); }
  catch (e) { return new Response(JSON.stringify({ day: null, rows: [], days: [] }), { headers: hdr }); }   // table not made yet
  const day = last && last.day;
  const rows = day ? await db.prepare('SELECT gp_name, works, msrs, pd, detail FROM nmms_block WHERE blk = ? AND day = ? ORDER BY pd DESC').bind(blk, day).raw() : [];
  const from = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const days = await db.prepare('SELECT day, gp_name, pd, msrs, works FROM nmms_block WHERE blk = ? AND day >= ? ORDER BY day').bind(blk, from).raw();
  const st = await db.prepare('SELECT at FROM sync_state WHERE key = ?').bind('nmms:' + blk).first();
  let name = null; try { const n = await db.prepare('SELECT name FROM nmms_meta WHERE blk = ?').bind(blk).first(); name = n && n.name; } catch (e) {}
  let pending = null; try { const pn = await db.prepare('SELECT total FROM sync_state WHERE key = ?').bind('nmmsnone:' + blk).first(); const v = String(pn && pn.total || ''); if (/^\d{8}$/.test(v)) { const iso = v.slice(0, 4) + '-' + v.slice(4, 6) + '-' + v.slice(6); if (!day || iso > day) pending = iso; } } catch (e) {}
  let gps = []; try { gps = (await db.prepare('SELECT gp_name FROM nmms_gps WHERE blk = ? ORDER BY gp_name').bind(blk).raw()).map((r) => r[0]); } catch (e) {}
  return new Response(JSON.stringify({ blk, block: name, gps, day, pending, at: st && st.at, live: !liveErr, error: liveErr, fields: ['gp_name', 'works', 'msrs', 'pd', 'detail'], rows, days }), { headers: hdr });
}

// ---------------- Labour on muster rolls per GP (Daily Mandays / dpc_sms_new.aspx), All and IAY only ----------------
// Column 5 "Maximum Expected Unskilled Labour Engagement as per e-Muster Roll". All − IAY = labour that should show on NMMS.
// Read twice a day: the first page open after 5 AM and after 10 AM IST (Koushik 2026-12-05).
const LABOUR_URLS = { 'WB-08-005': 'https://vbgramgrep.dord.gov.in/VBGRAMG/dpc_sms_new.aspx?payload=s-EAE7318qZfbkKMa-nWI2_GDaT6IMk1M_V-hq6VAudr_MipzGZjnvSVvg75mqcE4kjYF6lc4iN1fstgH1S5hukIYTkOcNcCXPPrlbaQqjwFPveOWbCQSIYl-LQTxEwr2u1nrEeGD47KdV6nGbpMxp_k4Dj6MQgCuHhzVVBo8zyUDtMHv5uDvv_zEhGKKYSTnBIX9YqfxCCHbYqgOUkPPwN8tc6jUfDiJuk3kBv1vJMHCulwsrOBMiOFRkkbsGaAh32Gst2KWg7IykDbYNxCTpqD4b2VYpLIvedgTqIS3zsdhAsBISmKoiUGZL1oate87UfP7HYFb-AjDpn5FxSnFu9jWjYZu9t0fhwTd4lc6Es' };
// the "IAY" scheme in the Work type list = exactly "State Scheme House for Individual-West Bengal"
// (NOT "Constr of State scheme House for Individuals", which also exists and has no works here)
const LABOUR_IAY = /^\s*state scheme house for individual\s*-\s*west bengal/i;
const LABOUR_SLOTS = [5, 10];                                // IST hours
function labourDue(lastAt) {            // the newest 5 AM / 10 AM IST slot that has passed, later than the last reading?
  const ist = new Date(Date.now() + 19800000), h = ist.getUTCHours();
  const day0 = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 19800000;   // today 00:00 IST in UTC ms
  const past = LABOUR_SLOTS.filter((x) => x <= h);
  const slot = past.length ? day0 + past[past.length - 1] * 3600000 : day0 - 86400000 + LABOUR_SLOTS[LABOUR_SLOTS.length - 1] * 3600000;
  return (lastAt || 0) < slot;
}
function labourRows(html) {           // GP rows of the result table only (the page is big)
  const i = html.search(/Maximum Expected Unskilled/i); if (i < 0) return [];
  const j = html.indexOf('</table>', i), part = html.slice(Math.max(0, html.lastIndexOf('<table', i)), j < 0 ? undefined : j + 8);
  return hrows(part).filter(({ t }) => t.length >= 8 && /^\d+$/.test(t[0]) && !/^total$/i.test(t[1]) && /[A-Z]/i.test(t[1]))
    .map(({ t }) => ({ name: t[1].toUpperCase(), n: hnum(t[4]), msrs: hnum(t[7]) }));
}
async function labourRead(blk, trace) {
  const tr = (x) => { if (trace) trace.push(x); };
  const u = LABOUR_URLS[blk]; if (!u) throw new Error('no Daily Mandays link for ' + blk);
  const c = nmmsClient();
  const pg = await c.get(u), f = hform(pg.html, pg.url);
  const upd = isoDmy((hstrip(pg.html).match(/last Updated on\s*:?\s*(\d{2}\/\d{2}\/\d{4})/i) || [])[1]);
  const all = labourRows(pg.html);
  tr({ step: 'all', updated: upd, rows: all.length, first: all.slice(0, 3), selects: Object.keys(f.sel) });
  if (!all.length) throw new Error('Daily Mandays: no GP rows (link changed?)');
  const nSc = Object.keys(f.sel).find((n) => f.sel[n].some((o) => LABOUR_IAY.test(o.v)));
  if (!nSc) throw new Error('Daily Mandays: IAY scheme not in the list');
  const fields = { [nSc]: f.sel[nSc].find((o) => LABOUR_IAY.test(o.v)).v, __EVENTTARGET: '', __EVENTARGUMENT: '' }; if (f.sub) fields[f.sub[0]] = f.sub[1];
  const look = (p) => ({ len: p.html.length, url: p.url.replace(/payload=[^&]+/, 'payload=…').slice(0, 120), title: hstrip((p.html.match(/<title>([\s\S]*?)<\/title>/i) || [])[1]).slice(0, 80),
    picked: (hform(p.html, p.url).sel[nSc] || []).filter((o) => o.on).map((o) => o.v).join('|').slice(0, 80),
    alert: (p.html.match(/alert\(['"]([^'"]{0,160})/i) || [])[1] || '', text: hstrip(p.html.slice(Math.max(0, p.html.search(/Maximum Expected|No Record|not found/i)))).slice(0, 300) });
  let p2 = await c.post(pg, fields), iay = labourRows(p2.html);
  tr({ step: 'iay (submit)', rows: iay.length, first: iay.slice(0, 3), ...look(p2) });
  if (!iay.length) {       // the list may post back on change first; then press Submit on that page
    const p1 = await c.post(pg, { [nSc]: fields[nSc], __EVENTTARGET: nSc, __EVENTARGUMENT: '' });
    tr({ step: 'iay change postback', ...look(p1) });
    const f1 = hform(p1.html, p1.url), fl = { [nSc]: fields[nSc], __EVENTTARGET: '', __EVENTARGUMENT: '' }; if (f1.sub) fl[f1.sub[0]] = f1.sub[1];
    p2 = await c.post(p1, fl); iay = labourRows(p2.html);
    tr({ step: 'iay (change + submit)', rows: iay.length, first: iay.slice(0, 3), ...look(p2) });
  }
  if (!iay.length) throw new Error('Daily Mandays: IAY filter gave no rows');
  const im = {}; for (const r of iay) im[hletters(r.name)] = r.n;
  return { day: upd || new Date(Date.now() + 19800000).toISOString().slice(0, 10), rows: all.map((r) => [r.name, r.n, im[hletters(r.name)] || 0]) };
}
async function labour(req, env, url) {
  const db = env.REPORTS, blk = url.searchParams.get('blk') || '';
  if (req.method !== 'GET') return json({ error: 'NOT_FOUND' }, 404);
  if (!BLK_RE.test(blk)) return json({ error: 'BAD_BLOCK' }, 400);
  const hdr = { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' };
  if (url.searchParams.get('debug') === '1') {
    const trace = []; try { await labourRead(blk, trace); } catch (e) { trace.push({ error: String(e && e.message || e) }); }
    return new Response(JSON.stringify(trace, null, 1), { headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
  await db.batch([db.prepare('CREATE TABLE IF NOT EXISTS nmms_labour (blk TEXT NOT NULL, day TEXT NOT NULL, gp_name TEXT NOT NULL, all_n INTEGER, iay_n INTEGER, PRIMARY KEY (blk, day, gp_name)) WITHOUT ROWID'),
    db.prepare('CREATE TABLE IF NOT EXISTS sync_state (key TEXT PRIMARY KEY, at TEXT, total INTEGER) WITHOUT ROWID')]);
  const st = await db.prepare('SELECT key, at FROM sync_state WHERE key IN (?, ?)').bind('lab:' + blk, 'lablock:' + blk).all();
  const at = {}; for (const x of st.results || []) at[x.key.split(':')[0]] = Date.parse(x.at) || 0;
  let err = null;
  if ((url.searchParams.get('force') === '1' || labourDue(at.lab)) && Date.now() - (at.lablock || 0) > 60000) {
    await stateStmt(env, 'lablock:' + blk, null).run();
    try {
      const r = await labourRead(blk);
      if (await writeBudget(env, r.rows.length + 1)) {
        await db.batch(r.rows.map((x) => db.prepare('INSERT INTO nmms_labour (blk, day, gp_name, all_n, iay_n) VALUES (?, ?, ?, ?, ?) ON CONFLICT(blk, day, gp_name) DO UPDATE SET all_n = excluded.all_n, iay_n = excluded.iay_n')
          .bind(blk, r.day, x[0], x[1], x[2])).concat([stateStmt(env, 'lab:' + blk, r.rows.length)]));
      }
    } catch (e) { err = String(e && e.message || e).slice(0, 200); }
  }
  const last = await db.prepare('SELECT max(day) AS day FROM nmms_labour WHERE blk = ?').bind(blk).first();
  const day = last && last.day;
  const rows = day ? await db.prepare('SELECT gp_name, all_n, iay_n FROM nmms_labour WHERE blk = ? AND day = ? ORDER BY gp_name').bind(blk, day).raw() : [];
  const s2 = await db.prepare('SELECT at FROM sync_state WHERE key = ?').bind('lab:' + blk).first();
  return new Response(JSON.stringify({ blk, day, at: s2 && s2.at, error: err, fields: ['gp_name', 'all', 'iay'], rows }), { headers: hdr });
}

/* ---------------------------------------------------------------------
   Muster Roll search for the Supervisor app (2026-12-08). VIEW ONLY: nothing is saved anywhere
   (no Supabase table, no D1, no R2). The Worker reads the PUBLIC portal report
   Citizen_html/Musternew.aspx (no login) the same way K-Desk "Filled MR" does:
   state page → district → block → GP report page → "Muster Roll" link → pick work → pick MR.
     GET /mr?a=works&q=7775          works of the user's GP whose code/name has q
     GET /mr?a=rolls&w=<work code>   filled muster rolls of that work
     GET /mr?a=roll&w=<code>&m=<MR value>   one muster roll (names, P/A per day, totals; no bank details)
   Optional &fy=2026-2027. Login token required (get_my_context: supervisor or admin; GP from the login).
   A small in-memory cache (5-10 min, lost when Cloudflare restarts the Worker) stops repeated portal reads.
   --------------------------------------------------------------------- */
const MR_BASE = 'https://vbgramgrep.dord.gov.in/VBGRAMG/';
const MR_TTL = 5 * 60000, MR_WORKS_TTL = 10 * 60000, MR_GP_TTL = 6 * 3600000;
const MR_MEM = new Map();                      // key → { at, ttl, v }
const MR_RATE = new Map();                     // user → [times]
function memGet(k) { const x = MR_MEM.get(k); if (!x) return null; if (Date.now() - x.at > x.ttl) { MR_MEM.delete(k); return null; } return x.v; }
function memPut(k, v, ttl) {
  if (MR_MEM.size > 200) for (const key of [...MR_MEM.keys()].slice(0, 50)) MR_MEM.delete(key);
  MR_MEM.set(k, { at: Date.now(), ttl, v });
}
function fyNow() {
  const d = new Date(Date.now() + 5.5 * 3600000), y = d.getUTCFullYear();
  return d.getUTCMonth() >= 3 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
}
async function myContext(token) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/get_my_context', {
    method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: '{}'
  });
  if (r.status === 401) return 'login';
  if (!r.ok) return null;
  return r.json();
}
const qget = (u, k) => { try { for (const [a, b] of new URL(u).searchParams) if (a.toLowerCase() === k) return b; } catch (e) {} return ''; };
function pageLinks(pg) {
  return [...pg.html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].map((m) => {
    let u = ''; try { u = new URL(hdec(m[1]), pg.url).href; } catch (e) {}
    return { url: u, text: hstrip(m[2]) };
  }).filter((l) => l.url && !/^javascript:/i.test(l.url));
}
const hasWorkList = (html) => /name="[^"]*ddlwork"/i.test(html);
// prefix WB-08-005-014 → GP's Muster Roll page (found once by walking the public report, then remembered a few hours)
const MR_GPNAME = new Map();                   // prefix → GP name from the login (link text fallback)
// a link on a report list page for this place: by its code in any URL parameter, else by its name
function mrPick(pg, re, code, names) {
  const ls = pageLinks(pg).filter((x) => re.test(x.url));
  const tok = new RegExp('(?:^|[=&/_?])' + code + '(?:$|[&#/_.])');
  const keys = names.filter(Boolean).map(hletters);
  return ls.find((x) => { try { for (const [, v] of new URL(x.url).searchParams) if (v.trim() === code) return true; } catch (e) {} return false; })
    || ls.find((x) => tok.test(x.url))
    || (keys.length && ls.find((x) => keys.includes(hletters(x.text))))
    || null;
}
// GP home page on the public report, built from codes + names (same address K-Desk builds), no walk needed
function mrGpUrl(prefix, fy) {
  const m = prefix.match(/^WB-(\d{2})-(\d{3})-(\d{3})$/); if (!m) return '';
  const nm = NMMS_NAMES['WB-' + m[1] + '-' + m[2]] || {}, gp = String(MR_GPNAME.get(prefix) || '').toUpperCase();
  if (!nm.dist || !nm.blk || !gp) return '';
  const dCode = '32' + m[1], bCode = dCode + m[2];
  const p = [['lflag', 'eng'], ['state_code', '32'], ['state_name', 'WEST BENGAL'], ['district_code', dCode], ['district_name', nm.dist],
    ['block_code', bCode], ['block_name', nm.blk], ['Panchayat_Code', bCode + m[3]], ['Panchayat_name', gp], ['fin_year', fy], ['check', '1']];
  return MR_BASE + 'IndexFrame.aspx?' + p.map(([k, v]) => k + '=' + encodeURIComponent(v).replace(/%20/g, '+')).join('&');
}
async function mrFromGp(c, home, fy) {
  const l = pageLinks(home).find((x) => /^MUSTER ROLLS?$/i.test(x.text));
  if (!l) throw new Error('"Muster Roll" link not on the GP page for ' + fy + ' (' + pageLinks(home).filter((x) => /Muster/i.test(x.url)).length + ' muster links)');
  const mr = await c.get(l.url, { headers: { Referer: home.url } });
  if (!hasWorkList(mr.html)) throw new Error('Muster Roll page has no work list (page: ' + hstrip(mr.html).slice(0, 120) + ')');
  return { mr, l };
}
async function mrGpPage(c, prefix, fy) {
  const m = prefix.match(/^WB-(\d{2})-(\d{3})-(\d{3})$/); if (!m) throw new Error('BAD_PREFIX');
  const dCode = '32' + m[1], bCode = dCode + m[2], gCode = bCode + m[3], key = 'gp:' + gCode + ':' + fy;
  const known = memGet(key);
  if (known) {
    try { const pg = await c.get(known.url, { headers: { Referer: known.ref } }); if (hasWorkList(pg.html)) return pg; } catch (e) {}
    MR_MEM.delete(key);
  }
  const nm = NMMS_NAMES['WB-' + m[1] + '-' + m[2]] || {};
  // 1st try: the GP page straight from its address (2 portal pages instead of 5); any trouble → the walk below
  const direct = mrGpUrl(prefix, fy);
  if (direct) {
    try { const home = await c.get(direct, { headers: { Referer: MR_BASE } }), { mr, l } = await mrFromGp(c, home, fy);
      memPut(key, { url: l.url, ref: home.url, gpUrl: direct }, MR_GP_TTL); return mr; }
    catch (e) { if (/portal HTTP 40[13]/.test(String(e && e.message))) throw new Error('GP page: ' + e.message); }   // blocked: the walk would fail too
  }
  // each step names itself in the error, so the app can show where the walk stopped
  const step = async (name, fn) => { try { return await fn(); } catch (e) { throw new Error(name + ': ' + String(e && e.message || e)); } };
  const seen = (pg, re) => { const ls = pageLinks(pg).filter((x) => re.test(x.url));
    return ls.length + ' match; e.g. ' + ls.slice(0, 2).map((x) => x.text.slice(0, 20) + ' → ' + x.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 110)).join(' | '); };
  let pg = await step('state page', () => c.get(MR_BASE + 'homestciti.aspx?state_code=32&state_name=WEST%20BENGAL&lflag=eng'));
  for (const [re, code, names, what] of [[/Homedist\.aspx/i, dCode, [nm.dist], 'district'],
                                         [/PoIndexFrame\.aspx/i, bCode, [nm.blk], 'block']]) {
    const l = mrPick(pg, re, code, names);
    if (!l) throw new Error(what + ' ' + code + ' link not found (' + seen(pg, re) + ')');
    const from = pg.url;
    pg = await step(what + ' page', () => c.get(l.url, { headers: { Referer: from } }));
  }
  const gre = /\/IndexFrame\.aspx/i;
  const g = mrPick(pg, gre, gCode, [MR_GPNAME.get(prefix)]);
  if (!g) throw new Error('GP ' + gCode + ' link not found (' + seen(pg, gre) + ')');
  // the GP page for the wanted year (same address K-Desk builds) when the link carries the names; else the link itself
  let gpUrl = g.url;
  if (qget(g.url, 'panchayat_code') && qget(g.url, 'block_name')) {
    const p = [['lflag', 'eng'], ['state_code', '32'], ['state_name', qget(g.url, 'state_name') || 'WEST BENGAL'], ['district_code', dCode], ['district_name', qget(g.url, 'district_name')],
      ['block_code', bCode], ['block_name', qget(g.url, 'block_name')], ['Panchayat_Code', gCode], ['Panchayat_name', qget(g.url, 'panchayat_name') || g.text], ['fin_year', fy], ['check', '1']];
    gpUrl = MR_BASE + 'IndexFrame.aspx?' + p.map(([k, v]) => k + '=' + encodeURIComponent(v || '').replace(/%20/g, '+')).join('&');
  }
  const from = pg.url;
  const home = await step('GP page', () => c.get(gpUrl, { headers: { Referer: from } }));
  const l = pageLinks(home).find((x) => /^MUSTER ROLLS?$/i.test(x.text));
  if (!l) throw new Error('"Muster Roll" link not on the GP page for ' + fy + ' (' + seen(home, /Muster/i) + ')');
  const mr = await step('Muster Roll page', () => c.get(l.url, { headers: { Referer: home.url } }));
  if (!hasWorkList(mr.html)) throw new Error('Muster Roll page has no work list (page: ' + hstrip(mr.html).slice(0, 120) + ')');
  memPut(key, { url: l.url, ref: home.url, gpUrl }, MR_GP_TTL);
  return mr;
}
const selName = (f, part) => Object.keys(f.sel).find((n) => new RegExp(part, 'i').test(n));
async function mrPickWork(c, page, code) {
  const find = (pg) => { const f = hform(pg.html, pg.url), ws = selName(f, 'ddlwork');
    return { f, ws, o: ws && f.sel[ws].find((x) => x.v.toUpperCase() === code.toUpperCase()) }; };
  let { f, ws, o } = find(page);
  if (!o) {                                     // not in the first list: search by the code's last part, as a person would
    const btn = (page.html.match(/<input\b[^>]*type="image"[^>]*name="([^"]*ImgbtnSearch)"/i) || [])[1], tx = Object.keys(f.f).find((n) => /txtSearch/i.test(n));
    if (!btn || !tx) return null;
    page = await c.post(page, { [tx]: code.split('/').pop(), [btn + '.x']: '10', [btn + '.y']: '10', __EVENTTARGET: '', __EVENTARGUMENT: '' });
    ({ f, ws, o } = find(page));
    if (!o) return null;
  }
  return { pg: await c.post(page, { [ws]: o.v, __EVENTTARGET: ws, __EVENTARGUMENT: '' }), wv: o.v, ws };
}
function mrRolls(html) {
  const f = hform(html, MR_BASE), ms = selName(f, 'ddlMsrno'), seen = new Set(), out = [];
  for (const o of (ms && f.sel[ms]) || []) {
    const p = o.v.split('~~'); if (p.length < 3) continue;
    const no = String(+p[0].trim() || p[0].trim()); if (seen.has(no)) continue;
    seen.add(no); out.push({ v: o.v, no, from: p[1].trim(), to: p[2].trim() });
  }
  return out;
}
const lbl = (html, end) => { const m = html.match(new RegExp('id="[^"]*_' + end + '"[^>]*>([\\s\\S]*?)</span>', 'i')); return m ? hstrip(m[1]) : ''; };
function mrRead(html) {
  const s = html.search(/id="[^"]*_grdShowRecords"/i); if (s < 0) return null;
  const tb = html.slice(s, html.indexOf('</table>', s) + 8);
  const rows = [];
  for (const m of tb.matchAll(/<tr\b([^>]*)>([\s\S]*?)(?=<tr\b|<\/table>)/gi)) {
    const cells = [...m[2].matchAll(/<t([dh])\b([^>]*)>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)].map((x) => ({ a: x[2], t: hstrip(x[3].replace(/<br\s*\/?>/gi, ' ')) }));
    rows.push({ a: m[1], cells });
  }
  const hi = rows.findIndex((r) => r.cells.some((x) => /^Total Attendance$/i.test(x.t))); if (hi < 0) return null;
  const cols = rows[hi].cells.map((x) => x.t), at = (re) => cols.findIndex((c) => re.test(c));
  const days = []; cols.forEach((c, k) => { if (/^\d{1,2}$/.test(c)) days.push(k); });
  const ci = { caste: at(/^Caste$/i), amt: at(/^Amt Due/i), vil: at(/^Village/i), tot: at(/^Total Attendance$/i), wage: at(/^Wage Per Day/i), cash: at(/^Total Cash payment/i), wl: at(/^Wagelist No/i),
    st: at(/^Status$/i), by: at(/^Attendance By/i), ek: at(/^eKyc/i) };
  const out = { cols: days.map((k) => cols[k]), rows: [], daily: [] };
  const Y = /lemonchiffon|yellow|#ffff00/i;
  for (const r of rows.slice(hi + 1)) {
    const t = r.cells.map((x) => x.t);
    if (/^\d+$/.test(t[0] || '')) {
      const reg = (t[1].match(/[A-Z]{2}-\d{2}-\d{3}-\d{3}-\d{3}\/[0-9A-Z-]+/i) || [''])[0];
      const g = (k) => (k >= 0 ? t[k] || '' : '');
      out.rows.push({ n: +t[0], name: (reg ? t[1].replace(reg, '') : t[1]).trim(), reg, caste: g(ci.caste), amt: g(ci.amt), vil: g(ci.vil), d: days.map((k) => t[k] || ''),
        tot: g(ci.tot), wage: g(ci.wage), cash: g(ci.cash), wl: g(ci.wl), st: g(ci.st), by: g(ci.by), ek: g(ci.ek),
        mob: Y.test(r.a) || r.cells.filter((x) => Y.test(x.a)).length >= r.cells.length - 2 });
    } else if (t.some((x) => /Daily\s*Attend/i.test(x))) {
      const k = t.findIndex((x) => /Daily\s*Attend/i.test(x)); out.daily = t.slice(k + 1, k + 1 + days.length);
    }
  }
  const body = hstrip(html), md = body.match(/Total\s*man\s*days\s*:?\s*(\d+(?:\.\d+)?)/i), cash = body.match(/Total Cash payment\(In Rs\.\)\s*Cash\s*([\d.]+)/i);
  out.head = { mr: lbl(html, 'lblMsrNo2'), from: lbl(html, 'lbldatefrom'), to: lbl(html, 'lbldateto'), code: lbl(html, 'lblWorkCode'), name: lbl(html, 'lblWorkName'),
    mb: lbl(html, 'mbno'), page: lbl(html, 'page_no'), sanction: lbl(html, 'lblSanctionno') };
  out.mandays = md ? md[1] : ''; out.cash = cash ? cash[1] : '';
  return out;
}
async function mrSearch(token, url) {
  const ctx = await myContext(token);
  if (ctx === 'login') return json({ error: 'JWT expired' }, 401);
  if (!ctx || !['gp_user', 'gp_admin', 'super_admin'].includes(ctx.role)) return json({ error: 'NOT_AUTHORIZED' }, 403);
  let prefix = ctx.jc_prefix || '';
  if (ctx.role === 'super_admin' && PREFIX_RE.test(url.searchParams.get('prefix') || '')) prefix = url.searchParams.get('prefix');
  if (!PREFIX_RE.test(prefix)) return json({ error: 'NO_GP' }, 400);
  if (ctx.gp_name) MR_GPNAME.set(prefix, ctx.gp_name);
  // a supervisor taps a few times a minute at most; this stops a stuck phone from hammering the portal
  const who = ctx.username || prefix, now = Date.now(), hits = (MR_RATE.get(who) || []).filter((t) => now - t < 60000);
  if (hits.length >= 20) return json({ error: 'TOO_FAST' }, 429);
  hits.push(now); MR_RATE.set(who, hits);

  const a = url.searchParams.get('a') || '', fy = /^\d{4}-\d{4}$/.test(url.searchParams.get('fy') || '') ? url.searchParams.get('fy') : fyNow();
  const w = String(url.searchParams.get('w') || '').trim().toUpperCase(), base = prefix + ':' + fy + ':';
  const hdr = { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const send = (v) => new Response(JSON.stringify({ fy, gp: ctx.gp_name, ...v }), { headers: hdr });
  try {
    const c = nmmsClient();
    if (a === 'works') {
      const q = String(url.searchParams.get('q') || '').trim().toUpperCase();
      if (q.length < 3) return json({ error: 'SHORT_QUERY' }, 400);
      let works = memGet(base + 'works');
      if (!works) {
        const pg = await mrGpPage(c, prefix, fy), f = hform(pg.html, pg.url), ws = selName(f, 'ddlwork');
        works = ((ws && f.sel[ws]) || []).filter((o) => /^\d{10}\//.test(o.v)).map((o) => o.t || o.v);
        memPut(base + 'works', works, MR_WORKS_TTL);
      }
      const gCode = prefix.replace(/^WB-(\d{2})-(\d{3})-(\d{3})$/, '32$1$2$3');
      let hit = works.filter((t) => t.startsWith(gCode + '/') && t.toUpperCase().includes(q));
      if (!hit.length) {
        // not in the page's first list: use the page's own "Search Key for Work" box (one more portal read)
        let sk = memGet(base + 'sk:' + q);
        if (!sk) {
          const pg = await mrGpPage(c, prefix, fy), btn = (pg.html.match(/<input\b[^>]*type="image"[^>]*name="([^"]*ImgbtnSearch)"/i) || [])[1];
          const f = hform(pg.html, pg.url), tx = Object.keys(f.f).find((n) => /txtSearch/i.test(n));
          sk = [];
          if (btn && tx) {
            const r = await c.post(pg, { [tx]: q, [btn + '.x']: '10', [btn + '.y']: '10', __EVENTTARGET: '', __EVENTARGUMENT: '' });
            const f2 = hform(r.html, r.url), ws2 = selName(f2, 'ddlwork');
            sk = ((ws2 && f2.sel[ws2]) || []).filter((o) => /^\d{10}\//.test(o.v)).map((o) => o.t || o.v);
          }
          memPut(base + 'sk:' + q, sk, MR_WORKS_TTL);
        }
        hit = sk.filter((t) => t.startsWith(gCode + '/'));
      }
      const list = hit.slice(0, 40).map((t) => {
        const m = t.match(/^(\d{10}\/[^(\s]+)\s*\(?([\s\S]*?)\)?$/); return { code: m ? m[1] : t, name: m ? m[2] : '' };
      });
      return send({ works: list, total: works.length });
    }
    if (!/^\d{10}\/[A-Z0-9/]+$/.test(w)) return json({ error: 'BAD_WORK' }, 400);
    if (a === 'rolls') {
      let v = memGet(base + 'rolls:' + w);
      if (!v) {
        const r = await mrPickWork(c, await mrGpPage(c, prefix, fy), w);
        if (!r) return send({ rolls: [], none: 'NOT_IN_GP' });
        v = mrRolls(r.pg.html); memPut(base + 'rolls:' + w, v, MR_TTL);
      }
      return send({ rolls: v });
    }
    if (a === 'roll') {
      const mv = String(url.searchParams.get('m') || ''); if (!/^\d+~~/.test(mv)) return json({ error: 'BAD_MR' }, 400);
      let v = memGet(base + 'roll:' + w + ':' + mv);
      if (!v) {
        const r = await mrPickWork(c, await mrGpPage(c, prefix, fy), w);
        if (!r) return json({ error: 'NOT_IN_GP' }, 404);
        const f = hform(r.pg.html, r.pg.url), ms = selName(f, 'ddlMsrno');
        if (!ms || !f.sel[ms].some((o) => o.v === mv)) return json({ error: 'MR_NOT_FOUND' }, 404);
        const pg = await c.post(r.pg, { [ms]: mv, [r.ws]: r.wv, __EVENTTARGET: ms, __EVENTARGUMENT: '' });
        v = mrRead(pg.html); if (!v) return json({ error: 'MR_NOT_READ' }, 502);
        memPut(base + 'roll:' + w + ':' + mv, v, MR_TTL);
      }
      return send({ roll: v });
    }
    return json({ error: 'BAD_ACTION' }, 400);
  } catch (e) {
    const known = memGet('gp:' + prefix.replace(/^WB-(\d{2})-(\d{3})-(\d{3})$/, '32$1$2$3') + ':' + fy);
    const msg = String(e && e.message || e);
    return json({ error: 'PORTAL', blocked: /portal HTTP (401|403)/.test(msg), message: msg, gpUrl: known ? known.gpUrl : mrGpUrl(prefix, fy) }, 502);
  }
}

/* ---------------------------------------------------------------------
   Setu Talk phone notifications (Web Push, SQL v256)
     POST /push {"ids":[message ids]}  with the SENDER's login token.
   The Worker asks Supabase chat_push_targets() (sender token + PUSH_KEY)
   for the phones to notify, encrypts the text for each phone (RFC 8291,
   aes128gcm) and signs with the VAPID key (RFC 8292). Secrets (Worker
   settings → Variables and Secrets): VAPID_PRIVATE_JWK, PUSH_KEY. Both are
   made once in Admin panel → Setu Talk → "Set up phone notifications".
   Free plan: at most 50 outgoing requests per call, so one call notifies
   about 40 phones; the page calls again while "left" is not empty.
   --------------------------------------------------------------------- */
const PUSH_BATCH = 40;
function b64u(buf) {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(s) {
  s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  const bin = atob(s), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function cat(...parts) {
  const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const enc = new TextEncoder();
async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
// RFC 8291: one record, aes128gcm
async function pushEncrypt(payload, p256dh, authSecret) {
  const ua = unb64u(p256dh), auth = unb64u(authSecret);
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, secret, cat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(payload), new Uint8Array([2]))));
  const head = new Uint8Array(21); head.set(salt, 0); new DataView(head.buffer).setUint32(16, 4096); head[20] = 65;
  return cat(head, asPub, ct);
}
// RFC 8292: VAPID JWT (ES256), one per push service origin
async function vapidAuth(jwkText, endpoint, cache) {
  const aud = new URL(endpoint).origin;
  if (cache[aud]) return cache[aud];
  const jwk = JSON.parse(jwkText);
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const pub = b64u(cat(new Uint8Array([4]), unb64u(jwk.x), unb64u(jwk.y)));
  const h = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const c = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://gramsetu.koushiktech.co.in' })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(h + '.' + c));
  cache[aud] = 'vapid t=' + h + '.' + c + '.' + b64u(sig) + ', k=' + pub;
  return cache[aud];
}
async function sbRpc(token, fn, args) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(args)
  });
  if (r.status === 401) return { login: true };
  if (!r.ok) return { error: (await r.text()).slice(0, 200) };
  return { data: await r.json() };
}
async function pushSend(token, req, env) {
  if (!env.VAPID_PRIVATE_JWK || !env.PUSH_KEY) return json({ error: 'PUSH_NOT_SET' }, 501);
  const body = await req.json().catch(() => ({}));
  const items = (Array.isArray(body.ids) ? body.ids : []).map((x) => (typeof x === 'object' ? x : { id: x, next: 0 }))
    .filter((x) => Number.isInteger(Number(x.id))).slice(0, 20);
  let budget = 46, sent = 0; const left = [], gone = [], ok = [], cache = {};
  for (const it of items) {
    if (budget < 3) { left.push(it); continue; }
    budget--;
    const r = await sbRpc(token, 'chat_push_targets', { p_message_id: Number(it.id), p_key: env.PUSH_KEY, p_offset: Number(it.next) || 0, p_limit: Math.min(PUSH_BATCH, budget - 2) });
    if (r.login) return json({ error: 'JWT expired' }, 401);
    if (r.error || !r.data) continue;
    const d = r.data, payload = JSON.stringify({ title: d.title, body: d.body, url: d.url, tag: d.tag });
    for (const t of d.targets || []) {
      budget--;
      try {
        const res = await fetch(t.endpoint, {
          method: 'POST', body: await pushEncrypt(payload, t.p256dh, t.auth),
          headers: { Authorization: await vapidAuth(env.VAPID_PRIVATE_JWK, t.endpoint, cache), 'Content-Encoding': 'aes128gcm',
                     'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' }
        });
        if (res.status === 404 || res.status === 410) gone.push(t.endpoint);
        else if (res.ok) { ok.push(t.endpoint); sent++; }
      } catch (e) { /* one phone failing must not stop the others */ }
    }
    if (d.more) left.push({ id: it.id, next: d.next });
  }
  if (gone.length || ok.length) { await sbRpc(token, 'push_report', { p_key: env.PUSH_KEY, p_gone: gone, p_ok: ok.slice(0, 200) }); }
  return json({ sent, gone: gone.length, left });
}

/* ---------------------------------------------------------------------
   Morning MR fill push (SQL v267), 08:00 IST
   Cron Trigger (Worker settings → Triggers → Cron Triggers): "30,35 2 * * *"
   (02:30 UTC = 08:00 IST; the 02:35 run only picks up phones the first
   run did not reach). No user token: Supabase push_morning_targets()
   checks PUSH_KEY and marks each phone done for the day, so a second run
   never sends twice. Only counts go out, never names or other details:
     "Gram Setu · PETLA · MR fill 5টা বাকি"
     "PBA 3 · Non-PBA 2 · সবচেয়ে পুরোনোটা 4 দিন দেরি"
   --------------------------------------------------------------------- */
async function sbKeyRpc(fn, args) {
  const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, {
    method: 'POST', headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args)
  });
  if (!r.ok) return { error: r.status + ' ' + (await r.text()).slice(0, 200) };
  return { data: await r.json() };
}
function morningText(gp) {
  const f = gp.fill || {}, n = Number(f.fill) || 0;
  const parts = ['PBA ' + (Number(f.pba) || 0) + ' · Non-PBA ' + (Number(f.other) || 0)];
  if (Number(f.late_days) >= 1) parts.push('সবচেয়ে পুরোনোটা ' + Number(f.late_days) + ' দিন দেরি');
  else if (Number(f.fill_today) > 0) parts.push(Number(f.fill_today) + 'টার period আজ শেষ');
  return { title: 'Gram Setu · ' + String(gp.name || '').slice(0, 40) + ' · MR fill ' + n + 'টা বাকি',
           body: parts.join(' · '), url: './admin.html#today', tag: 'morning-fill' };
}
async function morningPush(env) {
  if (!env.VAPID_PRIVATE_JWK || !env.PUSH_KEY) return { error: 'PUSH_NOT_SET' };
  let budget = 46, sent = 0, more = true; const gone = [], ok = [], cache = {};
  while (more && budget > 6) {
    budget--;
    const r = await sbKeyRpc('push_morning_targets', { p_key: env.PUSH_KEY, p_limit: budget - 3 });
    if (r.error || !r.data) return { error: r.error || 'NO_DATA', sent };
    more = !!r.data.more;
    for (const gp of r.data.gps || []) {
      const payload = JSON.stringify(morningText(gp));
      for (const t of gp.targets || []) {
        budget--;
        try {
          const res = await fetch(t.endpoint, {
            method: 'POST', body: await pushEncrypt(payload, t.p256dh, t.auth),
            headers: { Authorization: await vapidAuth(env.VAPID_PRIVATE_JWK, t.endpoint, cache), 'Content-Encoding': 'aes128gcm',
                       'Content-Type': 'application/octet-stream', TTL: '14400', Urgency: 'normal', Topic: 'morning-fill' }
          });
          if (res.status === 404 || res.status === 410) gone.push(t.endpoint);
          else if (res.ok) { ok.push(t.endpoint); sent++; }
        } catch (e) { /* one phone failing must not stop the others */ }
      }
    }
  }
  if (gone.length || ok.length) await sbKeyRpc('push_report', { p_key: env.PUSH_KEY, p_gone: gone, p_ok: ok.slice(0, 200) });
  return { sent, gone: gone.length, more };
}

/* ---------------------------------------------------------------------
   🤖 Passbook check (Admin → Account check, 2026-12-19)
     POST /passbook?path=<gp>/<user>/r2w….jpg   (login token)
     → { account_no, ifsc, holder_name, bank, cif_no, model }   (null where it could not read)
   Only account photos (file name r2w…) that this login may already open.
   The photo goes to Cloudflare Workers AI (binding AI) in the same Cloudflare account that
   already keeps it in R2; Workers AI keeps no copy and does not train on it. Nothing is saved:
   the result goes only back to the Admin's browser, and the Admin still presses Verify.
   Settings: binding AI (Workers AI) — needed. Optional variables: AI_MODEL (default below),
   AI_DAILY_CAP (default 150 reads per UTC day; counted in D1 REPORTS when it is linked).
   --------------------------------------------------------------------- */
const AI_MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
const PASSBOOK_RE = /^\d{1,5}\/[0-9a-f-]{36}\/r2w[A-Za-z0-9_-]{1,77}\.jpg$/;
const PASSBOOK_PROMPT = [
  'This is a photo of the first page of an Indian bank passbook (it may be in English, Bengali or Hindi, and may be rotated or blurry).',
  'Read ONLY these fields and answer with one JSON object and nothing else:',
  '{"account_no": "...", "ifsc": "...", "holder_name": "...", "bank": "...", "cif_no": "..."}',
  'account_no: the savings account number (labels like "A/c No", "Account No", "SB A/c", "খাতা নং", "হিসাব নং"). Digits only.',
  'Do NOT give the CIF / Customer ID / Customer No as account_no; put that in cif_no (digits only).',
  'ifsc: the 11-character IFSC code (4 letters, then 0, then 6 letters or digits), upper case.',
  'holder_name: the account holder name in English capital letters, as printed.',
  'bank: the bank name.',
  'Never output an Aadhaar number, phone number, address or date of birth.',
  'If a field is not visible or you are not sure of every character, use null for that field. Do not guess.'
].join('\n');

function bytesToB64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
function pbClean(v, re) {
  if (v == null) return null;
  const t = String(v).trim();
  if (!t || /^(null|none|n\/a|unknown)$/i.test(t)) return null;
  return re ? (re.test(t) ? t : null) : t;
}
function pbParse(raw) {
  let o = raw;
  if (typeof o === 'string') {
    const m = o.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { o = JSON.parse(m[0]); } catch (e) { return null; }
  }
  if (!o || typeof o !== 'object') return null;
  const acc = pbClean(String(o.account_no == null ? '' : o.account_no).replace(/\D+/g, ''), /^\d{6,20}$/);
  const cif = pbClean(String(o.cif_no == null ? '' : o.cif_no).replace(/\D+/g, ''), /^\d{6,20}$/);
  const ifsc = pbClean(String(o.ifsc == null ? '' : o.ifsc).toUpperCase().replace(/[^A-Z0-9]+/g, ''), /^[A-Z]{4}0[A-Z0-9]{6}$/);
  let name = pbClean(o.holder_name);
  if (name) name = name.toUpperCase().replace(/[^A-Z .]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || null;
  const bank = pbClean(o.bank);
  return { account_no: acc, ifsc, holder_name: name, bank: bank ? bank.slice(0, 80) : null, cif_no: cif };
}
async function passbookBudget(env) {   // true = allowed; counts one read per call in D1 (when linked)
  if (!env.REPORTS) return true;
  const cap = +env.AI_DAILY_CAP || 150, day = 'ai:' + utcDay();
  await env.REPORTS.prepare('CREATE TABLE IF NOT EXISTS usage_day (day TEXT PRIMARY KEY, w INTEGER) WITHOUT ROWID').run();
  const u = await env.REPORTS.prepare('SELECT w FROM usage_day WHERE day = ?').bind(day).first();
  if (((u && u.w) || 0) >= cap) return false;
  await env.REPORTS.prepare('INSERT INTO usage_day (day, w) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET w = w + 1').bind(day).run();
  return true;
}
async function readPassbook(token, url, env) {
  if (!env.AI) return json({ error: 'AI_NOT_SET' }, 503);
  const path = url.searchParams.get('path') || '';
  if (!PASSBOOK_RE.test(path)) return json({ error: 'BAD_PATH' }, 400);
  const ok = await allowed(token, path, 'read');
  if (ok === 'login') return json({ error: 'JWT expired' }, 401);
  if (!ok) return json({ error: 'NOT_AUTHORIZED' }, 403);
  const obj = await env.PHOTOS.get(path);
  if (!obj) return json({ error: 'PHOTO_NOT_FOUND' }, 404);
  const buf = await obj.arrayBuffer();
  if (!(await passbookBudget(env))) return json({ error: 'AI_DAILY_CAP' }, 429);
  const model = env.AI_MODEL || AI_MODEL;
  const out = await env.AI.run(model, {
    messages: [{ role: 'user', content: [
      { type: 'text', text: PASSBOOK_PROMPT },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + bytesToB64(buf) } }
    ] }],
    max_tokens: 200, temperature: 0
  });
  const res = pbParse(out && out.response != null ? out.response : out);
  if (!res || (!res.account_no && !res.ifsc && !res.holder_name)) return json({ error: 'AI_UNREADABLE' }, 422);
  return json({ ...res, model }, 200);
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(morningPush(env).then((r) => console.log('morning push', JSON.stringify(r)), (e) => console.log('morning push failed', String(e && e.message || e))));
  },

  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(req.url);

    if (url.pathname.startsWith('/reports/')) {
      try { return await reports(req, env, url); }
      catch (e) { return json({ error: 'WORKER_ERROR', message: String(e && e.message || e) }, 500); }
    }

    if (url.pathname === '/register' && req.method === 'PUT') {
      try {
        if (!env.REGISTER_KEY) return json({ error: 'REGISTER_KEY_NOT_SET' }, 500);
        if (!sameText(req.headers.get('X-Register-Key'), env.REGISTER_KEY)) return json({ error: 'BAD_KEY' }, 403);
        const prefix = url.searchParams.get('prefix') || '';
        if (!PREFIX_RE.test(prefix)) return json({ error: 'BAD_PREFIX' }, 400);
        const body = await req.arrayBuffer();
        if (!body.byteLength) return json({ error: 'EMPTY' }, 400);
        if (body.byteLength > REG_MAX) return json({ error: 'TOO_BIG' }, 413);
        const b = new Uint8Array(body, 0, 2);
        if (b[0] !== 0x1f || b[1] !== 0x8b) return json({ error: 'NOT_GZIP' }, 415);
        await env.PHOTOS.put('register/' + prefix + '.json.gz', body, { httpMetadata: { contentType: 'application/json', contentEncoding: 'gzip' } });
        return json({ ok: true, size: body.byteLength });
      } catch (e) {
        return json({ error: 'WORKER_ERROR', message: String(e && e.message || e) }, 500);
      }
    }

    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return json({ error: 'NOT_LOGGED_IN' }, 401);

    try {
      if (url.pathname === '/mr' && req.method === 'GET') return await mrSearch(token, url);
      if (url.pathname === '/push' && req.method === 'POST') return await pushSend(token, req, env);
      if (url.pathname === '/passbook' && req.method === 'POST') return await readPassbook(token, url, env);

      if (url.pathname === '/photo' && (req.method === 'PUT' || req.method === 'GET')) {
        const path = url.searchParams.get('path') || '';
        if (!PATH_RE.test(path)) return json({ error: 'BAD_PATH' }, 400);
        const ok = await allowed(token, path, req.method === 'PUT' ? 'insert' : 'read');
        if (ok === 'login') return json({ error: 'JWT expired' }, 401);
        if (!ok) return json({ error: 'NOT_AUTHORIZED' }, 403);

        if (req.method === 'PUT') {
          const body = await req.arrayBuffer();
          if (!body.byteLength) return json({ error: 'EMPTY' }, 400);
          if (body.byteLength > MAX_BYTES) return json({ error: 'PHOTO_TOO_BIG' }, 413);
          const b = new Uint8Array(body, 0, 3);
          if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return json({ error: 'NOT_JPEG' }, 415);
          if (await env.PHOTOS.head(path)) return json({ error: 'EXISTS' }, 409);
          await env.PHOTOS.put(path, body, { httpMetadata: { contentType: 'image/jpeg' } });
          return json({ ok: true, size: body.byteLength });
        }
        const obj = await env.PHOTOS.get(path);
        if (!obj) return json({ error: 'NOT_FOUND' }, 404);
        return new Response(obj.body, { headers: { ...CORS, 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' } });
      }

      if (url.pathname === '/register' && req.method === 'GET') {
        const prefix = url.searchParams.get('prefix') || '';
        if (!PREFIX_RE.test(prefix)) return json({ error: 'BAD_PREFIX' }, 400);
        const ok = await reportPrefixes(token);
        if (ok === 'login') return json({ error: 'JWT expired' }, 401);
        if (!ok.includes(prefix)) return json({ error: 'NOT_AUTHORIZED' }, 403);
        const obj = await env.PHOTOS.get('register/' + prefix + '.json.gz');
        if (!obj) return json({ error: 'NO_DATA' }, 404);
        return new Response(obj.body, {
          headers: { ...CORS, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'private, max-age=300' },
          encodeBody: 'manual'
        });
      }

      if (url.pathname === '/delete' && req.method === 'POST') {
        const paths = ((await req.json().catch(() => ({}))).paths || []).filter((p) => PATH_RE.test(p)).slice(0, 100);
        let n = 0;
        for (const p of paths) {
          const ok = await allowed(token, p, 'delete');   // SQL v255: 'delete' (chat photos: Admin only); same as 'read' for account photos
          if (ok === 'login') return json({ error: 'JWT expired' }, 401);
          if (ok) { await env.PHOTOS.delete(p); n++; }
        }
        return json({ deleted: n });
      }
      return json({ error: 'NOT_FOUND' }, 404);
    } catch (e) {
      return json({ error: 'WORKER_ERROR', message: String(e && e.message || e) }, 500);
    }
  }
};
