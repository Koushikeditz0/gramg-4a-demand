/* =====================================================================
   Minimal Supabase client (Auth + RPC) using the documented HTTP API.
   No external library: fewer downloads, nothing to break on a CDN outage.
     POST /auth/v1/token?grant_type=password|refresh_token
     POST /auth/v1/logout?scope=local          (this device only)
     POST /rest/v1/rpc/<function>
   ===================================================================== */
(function () {
  'use strict';
  var CFG = window.GRAMG_CONFIG || {};
  var STORE_KEY = 'gramg2.session';
  var AUTH_CODES = ['SESSION_REVOKED', 'NOT_LOGGED_IN', 'USER_DISABLED'];
  var session = readStore();
  var refreshing = null;

  function readStore() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); } catch (e) { return null; }
  }
  function writeStore(s) {
    session = s;
    try { if (s) localStorage.setItem(STORE_KEY, JSON.stringify(s)); else localStorage.removeItem(STORE_KEY); } catch (e) {}
  }
  // Another tab of this browser refreshed the token: pick it up.
  window.addEventListener('storage', function (e) { if (e.key === STORE_KEY) session = readStore(); });

  function ApiError(code, message, extra) {
    var err = new Error(message);
    err.code = code;
    extra = extra || {};
    err.status = extra.status; err.hint = extra.hint; err.network = !!extra.network;
    return err;
  }

  function request(path, opts) {
    opts = opts || {};
    var raw = opts.raw !== undefined;               // binary body (Storage upload)
    var headers = { 'apikey': CFG.SUPABASE_PUBLISHABLE_KEY, 'Content-Type': raw ? (opts.contentType || 'application/octet-stream') : 'application/json' };
    if (opts.auth !== false && session) headers['Authorization'] = 'Bearer ' + session.access_token;
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, opts.timeout || 20000);
    return fetch(CFG.SUPABASE_URL + path, {
      method: opts.method || 'POST', headers: headers, cache: 'no-store',
      body: raw ? opts.raw : JSON.stringify(opts.body === undefined ? {} : opts.body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      clearTimeout(timer);
      return res.text().then(function (text) {
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
        if (!res.ok) {
          var msg = (data && (data.message || data.msg || data.error_description || data.error)) || ('HTTP ' + res.status);
          var code = (data && (data.error_code || data.code)) || String(res.status);
          // Our database functions raise short UPPER_CASE codes (LIST_LOCKED, VERSION_CONFLICT, ...).
          if (typeof msg === 'string' && /^[A-Z][A-Z0-9_]{2,40}$/.test(msg)) code = msg;
          throw ApiError(code, msg, { status: res.status, hint: data && data.hint });
        }
        return data;
      });
    }, function () {
      clearTimeout(timer);
      throw ApiError('NETWORK', 'Server-এর সঙ্গে যোগাযোগ হয়নি। Internet connection দেখে আবার চেষ্টা করুন।', { network: true });
    });
  }

  function storeSession(d) {
    writeStore({
      access_token: d.access_token, refresh_token: d.refresh_token,
      expires_at: d.expires_at || Math.floor(Date.now() / 1000) + (d.expires_in || 3600),
      user_id: d.user && d.user.id
    });
  }

  function authLost(code) {
    writeStore(null);
    if (typeof api.onAuthLost === 'function') { try { api.onAuthLost(code); } catch (e) {} }
  }

  function refresh() {
    if (refreshing) return refreshing;
    var stored = readStore();                       // a sibling tab may already have refreshed
    if (stored && session && stored.refresh_token !== session.refresh_token &&
        stored.expires_at - Date.now() / 1000 > 60) { session = stored; return Promise.resolve(); }
    if (!session) return Promise.reject(ApiError('NOT_LOGGED_IN', 'NOT_LOGGED_IN'));
    refreshing = request('/auth/v1/token?grant_type=refresh_token',
                         { auth: false, body: { refresh_token: session.refresh_token } })
      .then(storeSession, function (e) {
        if (!e.network) {
          // Supabase sessions do not expire on their own here; a refresh token whose session
          // no longer exists means the session was ended elsewhere (device limit / admin).
          var gone = ['refresh_token_not_found', 'session_not_found', 'refresh_token_already_used'].indexOf(e.code) >= 0;
          authLost(gone ? 'SESSION_REVOKED' : 'SESSION_ENDED'); e.authLost = true;
        }
        throw e;
      })
      .then(function () { refreshing = null; }, function (e) { refreshing = null; throw e; });
    return refreshing;
  }

  function ensureFresh() {
    if (!session) return Promise.reject(ApiError('NOT_LOGGED_IN', 'NOT_LOGGED_IN'));
    if (session.expires_at - Date.now() / 1000 < 90) return refresh();
    return Promise.resolve();
  }

  // Shared reads (Admin panel speed, 2026-11-20): when two parts of a page ask the same
  // read-only function with the same arguments at the same time, only one request goes out.
  // Only requests still in flight are shared (never an old answer), every caller gets its own
  // copy, and any other call (it may be a write) stops the sharing of earlier requests.
  var shareNames = {}, inflight = {};
  function shareReads(names) { (names || []).forEach(function (n) { shareNames[n] = true; }); }
  function copy(d) { return d == null || typeof d !== 'object' ? d : JSON.parse(JSON.stringify(d)); }
  // Quick second try (2026-11-29): on a lossy connection a request sometimes gets its answer
  // only after 5-20 s, or never, although the server answered in well under a second.
  // For the opt-in functions below (read-only or safe to repeat), when no answer came after
  // quickMs a second identical request is sent; whichever answers first is used.
  // Opt-in per page (Admin, IAY Tracker, Report); nothing changes for other pages.
  var quickNames = {}, quickMs = 6000;
  function quickRetry(names, ms) { (names || []).forEach(function (n) { quickNames[n] = true; }); if (ms) quickMs = ms; }
  function rpcQuick(fn, args, opts) {
    if (!quickNames[fn]) return rpcOnce(fn, args, opts);
    return new Promise(function (resolve, reject) {
      var done = false, started = 1, failed = 0, timer = null;
      function go() {
        rpcOnce(fn, args, opts).then(function (d) {
          if (done) return; done = true; clearTimeout(timer); resolve(d);
        }, function (e) {
          if (done) return; failed++;
          if (started === 1 || failed >= started || e.authLost) { done = true; clearTimeout(timer); reject(e); }
        });
      }
      timer = setTimeout(function () { if (!done) { started = 2; go(); } }, quickMs);
      go();
    });
  }
  function rpc(fn, args, opts) {
    if (!shareNames[fn]) { inflight = {}; return rpcQuick(fn, args, opts); }
    var key = fn + '|' + JSON.stringify(args || {}), box = inflight;
    if (!box[key]) {
      var p = rpcQuick(fn, args, opts);
      box[key] = p;
      p.then(function () { if (box[key] === p) delete box[key]; }, function () { if (box[key] === p) delete box[key]; });
    }
    return box[key].then(copy);
  }

  function rpcOnce(fn, args, opts) {
    opts = opts || {};
    var attempt = 0;
    function once() {
      return ensureFresh().then(function () {
        return request('/rest/v1/rpc/' + fn, { body: args || {}, timeout: opts.timeout });
      }).catch(function (e) {
        if (e.authLost) throw e;
        if (e.status === 401 && /JWT expired/i.test(e.message) && attempt === 0) {
          attempt++; return refresh().then(once);
        }
        if (AUTH_CODES.indexOf(e.code) >= 0) { authLost(e.code); e.authLost = true; throw e; }
        // Safe retries for transient failures (only for idempotent calls)
        if (opts.retry && (e.network || e.status >= 500) && attempt < 3) {
          attempt++;
          return new Promise(function (r) { setTimeout(r, 1000 * Math.pow(2, attempt - 1)); }).then(once);
        }
        throw e;
      });
    }
    return once();
  }

  // Edge Function call with the user's own login token (same refresh rules as rpc).
  function callFunction(name, payload) {
    var attempt = 0;
    function once() {
      return ensureFresh().then(function () {
        return request('/functions/v1/' + name, { body: payload || {}, timeout: 30000 });
      }).catch(function (e) {
        if (e.authLost) throw e;
        if (e.status === 401 && /JWT expired/i.test(e.message) && attempt === 0) { attempt++; return refresh().then(once); }
        if (AUTH_CODES.indexOf(e.code) >= 0) { authLost(e.code); e.authLost = true; throw e; }
        if (e.status === 404 && !/^[A-Z_]+$/.test(e.message)) e.code = 'FUNCTION_NOT_DEPLOYED';
        if (e.status === 401 && /invalid jwt/i.test(e.message)) e.code = 'FUNCTION_JWT_SETTING';
        if (e.network) e.code = 'FUNCTION_UNREACHABLE';
        throw e;
      });
    }
    return once();
  }

  // Storage (private buckets; access is checked by the bucket's policies)
  function encPath(p) { return String(p).split('/').map(encodeURIComponent).join('/'); }
  function withAuth(fn) {
    var attempt = 0;
    function once() {
      return ensureFresh().then(fn).catch(function (e) {
        if (e.authLost) throw e;
        if (attempt === 0 && /jwt expired|exp.* claim/i.test(e.message || '')) { attempt++; return refresh().then(once); }
        if (e.network) e.code = 'NETWORK';
        throw e;
      });
    }
    return once();
  }
  var storage = {
    upload: function (bucket, path, blob, contentType) {
      return withAuth(function () {
        return request('/storage/v1/object/' + bucket + '/' + encPath(path),
                       { raw: blob, contentType: contentType || blob.type, timeout: 60000 });
      });
    },
    // link that works for a few minutes, without the login token
    signedUrl: function (bucket, path, seconds) {
      return withAuth(function () {
        return request('/storage/v1/object/sign/' + bucket + '/' + encPath(path), { body: { expiresIn: seconds || 300 } });
      }).then(function (r) {
        var u = r && (r.signedURL || r.signedUrl) || '';
        return /^https?:/.test(u) ? u : CFG.SUPABASE_URL + '/storage/v1' + u;
      });
    },
    remove: function (bucket, paths) {
      if (!paths || !paths.length) return Promise.resolve([]);
      return withAuth(function () {
        return request('/storage/v1/object/' + bucket, { method: 'DELETE', body: { prefixes: paths } });
      });
    }
  };

  // Account copy photos: Cloudflare R2 through the photo Worker (file name starts with "r2"),
  // or the Supabase bucket for older photos / when no Worker is set.
  var BUCKET = 'account-copies';
  function isR2(path) { return /^r2/.test(String(path).split('/').pop() || ''); }
  function workerUrl() { return String(CFG.PHOTO_WORKER_URL || '').replace(/\/+$/, ''); }
  function worker(method, route, body, ctype) {
    var attempt = 0;
    function once() {
      return ensureFresh().then(function () {
        return fetch(workerUrl() + route, {
          method: method, cache: 'no-store', body: body,
          headers: Object.assign({ 'Authorization': 'Bearer ' + session.access_token }, ctype ? { 'Content-Type': ctype } : {})
        });
      }).then(function (res) {
        if (res.status === 401 && attempt === 0) { attempt++; return refresh().then(once); }
        if (!res.ok) {
          return res.text().then(function (t) {
            var d = null; try { d = JSON.parse(t); } catch (e) {}
            var code = (d && d.error) || ('HTTP ' + res.status);
            var er = ApiError(code, code, { status: res.status }); er.data = d; throw er;
          });
        }
        return res;
      }, function (e) {
        if (e && e.code) throw e;
        throw ApiError('NETWORK', 'Photo server-এর সঙ্গে যোগাযোগ হয়নি। Internet দেখে আবার চেষ্টা করুন।', { network: true });
      });
    }
    return once();
  }
  var photos = {
    usesR2: function () { return !!workerUrl(); },
    isR2: isR2,
    upload: function (path, blob) {
      if (isR2(path)) return worker('PUT', '/photo?path=' + encodeURIComponent(path), blob, 'image/jpeg');
      return storage.upload(BUCKET, path, blob, 'image/jpeg');
    },
    blob: function (path) {
      if (isR2(path)) return worker('GET', '/photo?path=' + encodeURIComponent(path)).then(function (r) { return r.blob(); });
      return storage.signedUrl(BUCKET, path, 120).then(function (u) { return fetch(u); })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); });
    },
    remove: function (paths) {
      paths = paths || [];
      var r2 = paths.filter(isR2), sb = paths.filter(function (p) { return !isR2(p); });
      var jobs = [];
      if (sb.length) jobs.push(storage.remove(BUCKET, sb));
      if (r2.length) {
        if (!workerUrl()) jobs.push(Promise.reject(new Error('PHOTO_WORKER_URL missing')));
        else jobs.push(worker('POST', '/delete', JSON.stringify({ paths: r2 }), 'application/json'));
      }
      return Promise.all(jobs);
    }
  };

  function signIn(email, password) {
    return request('/auth/v1/token?grant_type=password', { auth: false, body: { email: email, password: password } })
      .then(storeSession);
  }

  function signOut() {
    var had = !!session;
    // direct request (not rpc) so a voluntary logout never triggers the "session lost" message
    var p = had ? request('/rest/v1/rpc/logout_session', {}).catch(function () {}) : Promise.resolve();
    return p.then(function () {
      return had && session ? request('/auth/v1/logout?scope=local', {}).catch(function () {}) : null;
    }).then(function () { writeStore(null); });
  }

  // Work Register (R6.12 data the Raspberry Pi keeps in R2), read through the same Worker
  function register(prefix) {
    if (!workerUrl()) return Promise.reject(ApiError('NO_WORKER', 'PHOTO_WORKER_URL missing'));
    return worker('GET', '/register?prefix=' + encodeURIComponent(prefix)).then(function (r) { return r.json(); });
  }

  // Payment reports (Muster Track / FTO / block summary) the Raspberry Pi keeps in Cloudflare D1, same Worker
  function payReport(kind, prefix) {
    if (!workerUrl()) return Promise.reject(ApiError('NO_WORKER', 'PHOTO_WORKER_URL missing'));
    return worker('GET', '/reports/' + kind + '?prefix=' + encodeURIComponent(prefix)).then(function (r) { return r.json(); });
  }

  // Muster Roll search (Supervisor app, view only): the Worker reads the public portal report, nothing is saved
  function mr(params) {
    if (!workerUrl()) return Promise.reject(ApiError('NO_WORKER', 'PHOTO_WORKER_URL missing'));
    var q = Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
    return worker('GET', '/mr?' + q).then(function (r) { return r.json(); });
  }

  // Setu Talk phone notifications (SQL v256): the Worker notifies the phones for these new messages
  function push(ids) {
    if (!workerUrl()) return Promise.resolve(null);
    return worker('POST', '/push', JSON.stringify({ ids: ids }), 'application/json').then(function (r) { return r.json(); });
  }

  // Supabase session id of this login (from the access token), '' when unknown. Read only, used to skip waits.
  function sessionId() {
    try {
      var p = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      while (p.length % 4) p += '=';
      return JSON.parse(atob(p)).session_id || '';
    } catch (e) { return ''; }
  }

  var api = {
    sessionId: sessionId,
    mr: mr, push: push,
    signIn: signIn, signOut: signOut, rpc: rpc, shareReads: shareReads, quickRetry: quickRetry, callFunction: callFunction, storage: storage, photos: photos, register: register, payReport: payReport,
    hasSession: function () { return !!session; },
    userId: function () { return session && session.user_id; },
    onAuthLost: null
  };
  window.GramgSB = api;
})();
