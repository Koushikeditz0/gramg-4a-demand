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

   Work Register (Report page 📒 tab), stored in the same R2 bucket under register/:
     PUT  /register?prefix=WB-08-005-014   from the Raspberry Pi, header X-Register-Key
          (= Worker secret REGISTER_KEY), body = gzipped JSON of R6.12 for that GP
     GET  /register?prefix=WB-08-005-014   from the Report page with the login token;
          allowed only when report_context lists that GP for this user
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
   Today on NMMS: POST /reports/nmms (Pi key) · GET /reports/nmms?blk= (public) — see nmms() below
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
  // TEST: can Cloudflare's own servers open the public NMMS report? (if yes, the page can read it live without the Pi)
  if (route === 'nmms-probe') {
    const t0 = Date.now();
    try {
      const r = await fetch('https://vbgramgrep.dord.gov.in/vbgramg/NMMS_DailyAttendance.aspx?payload=IzziLNAymJchlcnPPacnsdQoI-ngHemmVBANi0W1zLOIojjaqznheXKmUrJz5koid96Il_lQ5mXgyt7BarQWJIoGc63C1lqjyk8OS8WvNlw',
        { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', Accept: 'text/html', 'Accept-Encoding': 'identity' }, redirect: 'follow' });
      const h = await r.text();
      return json({ ok: r.ok, status: r.status, ms: Date.now() - t0, bytes: h.length, colo: (req.cf && req.cf.colo) || '',
        title: ((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim().slice(0, 80), stateList: /<select[^>]*state/i.test(h) });
    } catch (e) { return json({ ok: false, error: String(e && e.message || e), ms: Date.now() - t0 }); }
  }

  if (route === 'keys' || route === 'push' || route === 'snap') {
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
    }
    out.at = await states(['fto_blk:' + blk, 'delay:' + blk]);
    return new Response(JSON.stringify(out), { headers: hdr });
  }
  return json({ error: 'NOT_FOUND' }, 404);
}

/* Today on NMMS (block). Pi: POST /reports/nmms (X-Register-Key) {blk, name, all?:[gp_name], day, rows:[[gp_name, works, msrs, pd, detail_json|null]]}
   — the day's rows are replaced. Page (no login, the figures are public on the portal):
   GET /reports/nmms?blk=WB-08-005 → { day, at, fields, rows (latest day, with detail), days:[[day, gp_name, pd, msrs, works]] (8 days) } */
const NMMS_SQL = `CREATE TABLE IF NOT EXISTS nmms_block (blk TEXT NOT NULL, day TEXT NOT NULL, gp_name TEXT NOT NULL,
  works INTEGER, msrs INTEGER, pd REAL, detail TEXT, at TEXT, PRIMARY KEY (blk, day, gp_name)) WITHOUT ROWID`;
async function nmms(req, env, url) {
  const db = env.REPORTS;
  if (req.method === 'POST') {
    if (!env.REGISTER_KEY) return json({ error: 'REGISTER_KEY_NOT_SET' }, 500);
    if (!sameText(req.headers.get('X-Register-Key'), env.REGISTER_KEY)) return json({ error: 'BAD_KEY' }, 403);
    const b = await req.json().catch(() => null);
    if (!b || !BLK_RE.test(b.blk || '') || !DAY_RE.test(b.day || '')) return json({ error: 'BAD_INPUT' }, 400);
    const rows = (Array.isArray(b.rows) ? b.rows : []).filter((r) => Array.isArray(r) && r[0]).slice(0, 100);
    if (!(await writeBudget(env, rows.length * 2 + 2))) return json({ error: 'DAILY_WRITE_CAP' }, 429);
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
    return json({ ok: true, rows: rows.length, w });
  }
  if (req.method !== 'GET') return json({ error: 'NOT_FOUND' }, 404);
  const blk = url.searchParams.get('blk') || '';
  if (!BLK_RE.test(blk)) return json({ error: 'BAD_BLOCK' }, 400);
  const hdr = { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=120' };
  let last;
  try { last = await db.prepare('SELECT max(day) AS day FROM nmms_block WHERE blk = ?').bind(blk).first(); }
  catch (e) { return new Response(JSON.stringify({ day: null, rows: [], days: [] }), { headers: hdr }); }   // table not made yet
  const day = last && last.day;
  const rows = day ? await db.prepare('SELECT gp_name, works, msrs, pd, detail FROM nmms_block WHERE blk = ? AND day = ? ORDER BY pd DESC').bind(blk, day).raw() : [];
  const from = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const days = await db.prepare('SELECT day, gp_name, pd, msrs, works FROM nmms_block WHERE blk = ? AND day >= ? ORDER BY day').bind(blk, from).raw();
  const st = await db.prepare('SELECT at FROM sync_state WHERE key = ?').bind('nmms:' + blk).first();
  let name = null; try { const n = await db.prepare('SELECT name FROM nmms_meta WHERE blk = ?').bind(blk).first(); name = n && n.name; } catch (e) {}
  let gps = []; try { gps = (await db.prepare('SELECT gp_name FROM nmms_gps WHERE blk = ? ORDER BY gp_name').bind(blk).raw()).map((r) => r[0]); } catch (e) {}
  return new Response(JSON.stringify({ blk, block: name, gps, day, at: st && st.at, fields: ['gp_name', 'works', 'msrs', 'pd', 'detail'], rows, days }), { headers: hdr });
}

export default {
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
          const ok = await allowed(token, p, 'read');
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
