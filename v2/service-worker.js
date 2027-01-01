// v2 service worker: caches only the app shell (same origin). Data requests go to
// Supabase (another origin) and are never cached, so offline never shows stale data
// as if it were saved.
const CACHE_NAME = 'gramg-4a-demand-v2.144.0';
const APP_SHELL = ['./', './index.html', './manifest.json', './js/config.js?v=20261106b', './js/sb-client.js?v=20261209a', './js/sup-mr.js?v=20261210a', './js/sb-client.js?v=20261129a', './js/gramg-adapter.js?v=20261130a', './js/sup-requests.js?v=20261121c', './js/sup-talk.js?v=20261228a', './js/admin-talk.js?v=20261218m', './admin.html', './css/setu-tokens.css?v=20261208c', './js/iay-dash.js?v=20261213a', './js/admin.js?v=20261218u', './js/admin-masters.js?v=20261231a', './js/admin-villages.js?v=20261210p1', './js/admin-signup.js?v=20261114a', './js/admin-aadhaar.js?v=20261116r', './js/admin-wlcaste.js?v=20261115a', './js/admin-registers.js?v=20261128a', './js/admin-iaytrk.js?v=20261212a', './js/admin-pipeline.js?v=20261228b', './js/admin-shell.js?v=20261228b', './js/admin-simple.js?v=20261219q', './js/admin-requests.js?v=20261210p1', './js/admin-vreq.js?v=20270101b', './js/admin-bankqueue.js?v=20261231a', './js/admin-masterdata.js?v=20261129b', './js/admin-dbver.js?v=20261226b', './js/admin-search.js?v=20270101h', './js/admin-qlinks.js?v=20261219a', './js/vendor/qrcode-1.4.4.js', './join.html', './js/import-map.js?v=20261215a', './js/i18n.js?v=20261208b', './iay.html', './report.html', './js/sb-client.js?v=20261202a', './js/report-utils.js?v=20261230a', './js/report.js?v=20261231b', './js/report-pay.js?v=20261230b', './js/report-ov.js?v=20261231a', './js/report-jc.js?v=20270101c', './js/admin-report.js?v=20261210a', './js/iay.js?v=20261214n', './js/iay-simple.js?v=20261212a', './js/iay-summary.js?v=20261110c', './icon-192.png?v=20261209b', './icon-512.png?v=20261209b', './icon-maskable-192.png?v=20261209b', './icon-maskable-512.png?v=20261209b', './apple-touch-icon.png?v=20261209b', './favicon-32.png?v=20261209b', './icon-shine.svg?v=20261209b', './logo-shine.svg?v=20261209b'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE_NAME).then(c => c.addAll(APP_SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const fresh = () => fetch(req).then(res => {
    if (res && res.ok) { const copy = res.clone(); caches.open(CACHE_NAME).then(c => c.put(req, copy)); }
    return res;
  });
  // Speed (2026-11-20): scripts with a ?v= version, vendor libraries and icons open from the cache
  // at once and are refreshed in the background for the next visit. A changed script gets a new
  // ?v=, so it is a new address and always comes from the network. Pages (HTML) stay network-first.
  const versioned = /[?&]v=/.test(url.search) || /\/js\/vendor\//.test(url.pathname) || /\.(png|svg)$/.test(url.pathname);
  if (versioned) {
    e.respondWith(caches.match(req).then(hit => {
      const net = fresh().catch(() => hit);
      if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
      return net;
    }));
    return;
  }
  e.respondWith(fresh().catch(() => caches.match(req).then(c => c || caches.match('./index.html'))));
});

// Setu Talk phone notifications (SQL v256): the Worker sends {title, body, url, tag}
// Morning MR fill (SQL v267): tag 'morning-fill', url './admin.html#today' → a tap opens Today
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Setu Talk', {
    body: d.body || '', tag: d.tag || 'setu-talk', renotify: true,
    icon: './icon-192.png?v=20261209b', badge: './icon-192.png?v=20261209b', data: { url: d.url || './?talk=1' }
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const target = new URL((e.notification.data && e.notification.data.url) || './?talk=1', self.registration.scope);
  const admin = /admin\.html/.test(target.pathname);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      const u = new URL(c.url);
      if (admin === /admin\.html/.test(u.pathname)) { c.postMessage(target.hash === '#today' ? { gsToday: 1 } : { setuTalk: 1 }); return c.focus(); }
    }
    return self.clients.openWindow(target.href);
  }));
});
