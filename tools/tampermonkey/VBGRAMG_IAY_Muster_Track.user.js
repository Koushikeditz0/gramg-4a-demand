// ==UserScript==
// @name         VB-G RAM G — IAY Musterroll Tracking → IAY Tracker
// @namespace    koushik.gp.tools.iay.track
// @version      1.0
// @description  On the portal's "Musterroll Tracking" report (S5.26): one button sends Filled / Wagelist status of every IAY MR to the IAY Tracker. Use it when the R4.2 pages do not load.
// @match        https://vbgramgstrep.dord.gov.in/VBGRAMG/dynamic_muster_track.aspx*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @connect      wbzybizfpdalpukfzefk.supabase.co
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  const URL_ = 'https://wbzybizfpdalpukfzefk.supabase.co/rest/v1/rpc/iay_status_patch';
  const PUB = 'sb_publishable_fCY9paYMNTyepXdI7YRhkw_2u85P7bn';   // public key (same as the website)
  const BATCH = 3000;
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const gmGet = (k, d) => { try { return typeof GM_getValue === 'function' ? GM_getValue(k, d) : (localStorage.getItem('iaytrk_' + k) ?? d); } catch (e) { return d; } };
  const gmSet = (k, v) => { try { typeof GM_setValue === 'function' ? GM_setValue(k, v) : localStorage.setItem('iaytrk_' + k, v); } catch (e) {} };

  // Table columns: SNo | Panchayat | MR no | Staff | Record no | Work code | Closure date | Filling status | … | Wagelist No. | …
  // Only IAY works (…/IAY/…) are used. WL Generated = a Wagelist number is there; Filled = not "Pending for filling".
  function collect(doc) {
    const items = [], gps = {}; let rows = 0;
    for (const tr of doc.querySelectorAll('tr')) {
      const td = tr.querySelectorAll(':scope > td'); if (td.length < 9) continue;
      const c = [...td].map(x => clean(x.textContent));
      if (!/^\d+$/.test(c[0]) || !/^\d+$/.test(c[2]) || c[5].indexOf('/IAY/') < 0) continue;
      rows++;
      const rest = c.slice(7).join(' ');
      const s = /\d{10}WL\d+/.test(rest) ? 'WL Generated' : /^Pending for filling/i.test(c[7]) ? '' : /^Filled/i.test(c[7]) ? 'Filled' : '';
      gps[c[1]] = (gps[c[1]] || 0) + 1;
      if (s) items.push({ w: c[5], m: c[2], s });
    }
    return { items, rows, gps };
  }

  function post(body) {
    return new Promise((res, rej) => {
      const headers = { 'Content-Type': 'application/json', apikey: PUB }, data = JSON.stringify(body);
      const done = (st, t) => { let j = null; try { j = JSON.parse(t); } catch (e) {} if (st >= 200 && st < 300) res(j || {}); else rej(new Error((j && (j.message || j.hint)) || 'HTTP ' + st)); };
      if (typeof GM_xmlhttpRequest === 'function') GM_xmlhttpRequest({ method: 'POST', url: URL_, headers, data, timeout: 120000,
        onload: r => done(r.status, r.responseText), onerror: () => rej(new Error('network')), ontimeout: () => rej(new Error('timeout')) });
      else fetch(URL_, { method: 'POST', headers, body: data }).then(r => r.text().then(t => done(r.status, t)), () => rej(new Error('network')));
    });
  }

  function ui() {
    if (document.getElementById('iaytrk-btn')) return;
    const b = document.createElement('button'); b.id = 'iaytrk-btn'; b.textContent = '📡 Send IAY status to Tracker';
    b.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:99999;padding:10px 14px;border:0;border-radius:8px;background:#1f4e79;color:#fff;font:600 13px Arial;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3)';
    const m = document.createElement('div'); m.id = 'iaytrk-msg';
    m.style.cssText = 'position:fixed;right:14px;bottom:60px;z-index:99999;max-width:340px;padding:8px 10px;border-radius:8px;background:#fff;border:1px solid #999;font:12px Arial;display:none;white-space:pre-line';
    document.body.append(m, b);
    const say = t => { m.style.display = 'block'; m.textContent = t; };
    b.onclick = async () => {
      const d = collect(document);
      if (!d.rows) return say('No IAY rows on this page. First choose the Panchayat (ALL is fine), click Show, and wait for the table.');
      let key = gmGet('trkKey', '');
      if (!key) { key = (prompt('Paste your IAY Tracker sync key (iay_…). It is saved in this script only.') || '').trim(); if (!/^iay_[0-9a-f]{48}$/.test(key)) return say('That is not a valid sync key.'); gmSet('trkKey', key); }
      const gl = Object.keys(d.gps).map(g => g + ' ' + d.gps[g]).join(', ');
      if (!confirm('IAY MRs on this page: ' + d.rows + '\nFilled / Wagelist rows to send: ' + d.items.length + '\n' + gl + '\n\nSend to the IAY Tracker? (Only Filled / WL Generated is updated; nothing is deleted.)')) return;
      b.disabled = true; let matched = 0, updated = 0;
      try {
        for (let i = 0; i < d.items.length; i += BATCH) {
          say('Sending ' + Math.min(i + BATCH, d.items.length) + ' / ' + d.items.length + '…');
          const r = await post({ p_key: key, p_items: d.items.slice(i, i + BATCH), p_source: 'Muster Track v1.0' });
          matched += r.matched || 0; updated += r.updated || 0;
        }
        say('✅ Done. Sent ' + d.items.length + ', found in Tracker ' + matched + ', status changed ' + updated + '.');
      } catch (e) {
        if (/BAD_KEY/.test(e.message)) { gmSet('trkKey', ''); say('❌ Sync key is not valid. Click again and paste a new key from the IAY Tracker.'); }
        else say('❌ ' + e.message);
      }
      b.disabled = false;
    };
  }
  if (typeof module !== 'undefined') module.exports = { collect };
  else ui();
})();
