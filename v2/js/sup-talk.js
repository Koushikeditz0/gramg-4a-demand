/* =====================================================================
   Supervisor app — "Setu Talk" (SQL v255): group chat of the GP.
   All supervisors of the GP + Admin. Text, links (tutorial videos) and
   photos. Admin can delete, mute / ban, and switch to "Admin only".
   Home: tile with the unread number + a card under "আজকের কাজ" with the
   newest message (Admin's first); the card hides when all is read.
   New messages are asked for every 5 seconds while the chat is open,
   and when Home is shown (no extra library, same RPC path as the rest).
   Uses the main page's helpers (setSection, renderGsBar, showStatus,
   askYesNo, curSection) and window.GramgSB.
   ===================================================================== */
/* global setSection, renderGsBar, showStatus, askYesNo, curSection, currentUser */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('talkPage') || !SB) return;

  var POLL_MS = 5000, MAX_KB = 300;
  var tk = { msgs: [], byId: {}, last: 0, since: null, me: {}, settings: { enabled: false }, pinned: [], home: null,
             urls: {}, timer: null, busy: false, img: null, imgKb: 0, oldest: null, noOlder: false, setup: false, readSent: 0,
             reply: null, push: { key: undefined, on: false, all: false } };

  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function bn(n) { return String(n).replace(/\d/g, function (d) { return '০১২৩৪৫৬৭৮৯'[d]; }); }
  function fmt(s) {
    if (!s) return '';
    var d = new Date(s), now = new Date();
    var t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return t;
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + t;
  }
  function dayLabel(s) {
    var d = new Date(s), now = new Date(), y = new Date(now.getTime() - 864e5);
    if (d.toDateString() === now.toDateString()) return 'আজ';
    if (d.toDateString() === y.toDateString()) return 'গতকাল';
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  var ERR = { CHAT_OFF: 'Setu Talk এখন বন্ধ আছে।', ADMIN_ONLY: 'এখন শুধু Admin লিখতে পারবেন।', MUTED: 'Admin আপনাকে কিছুক্ষণের জন্য লেখা বন্ধ রেখেছেন।',
              CHAT_BANNED: 'Admin আপনাকে Setu Talk থেকে বন্ধ রেখেছেন।', TOO_FAST: 'একটু ধীরে, ৫ সেকেন্ড পরে আবার পাঠান।',
              HOUR_LIMIT: 'এক ঘণ্টায় ৩০টার বেশি মেসেজ পাঠানো যায় না। একটু পরে চেষ্টা করুন।', IMAGE_LIMIT: 'আজ ১০টা ছবি পাঠানো হয়ে গেছে। কাল আবার পাঠাতে পারবেন।',
              NO_IMAGES: 'Admin এখন ছবি পাঠানো বন্ধ রেখেছেন।', TOO_LONG: 'মেসেজ ১০০০ অক্ষরের মধ্যে রাখুন।', EMPTY: 'কিছু লিখুন বা ছবি দিন।',
              NO_AADHAAR: 'আধার নম্বর এখানে লেখা যাবে না।', BAD_IMAGE: 'ছবি পাঠানো যায়নি, আবার দিন।', PHOTO_TOO_BIG: 'ছবিটা বড়, আবার দিন।',
              NOT_FOUND: 'মেসেজটা আর নেই।', NETWORK: 'Internet নেই বা দুর্বল। আবার চেষ্টা করুন।' };
  function errText(e) { return ERR[e && e.code] || ERR[e && e.message] || (e && e.message) || String(e); }
  function missing(e) { return e && e.status === 404; }

  // ---------------------------------------------------------------- Home tile + card
  function paintHome() {
    var h = tk.home, tile = $('gsTalkTile'), card = $('nhTalk'), n = $('gsNTalk');
    var on = !!(h && h.enabled);
    if (tile) tile.style.display = on ? '' : 'none';
    if (n) n.textContent = on && h.unread ? bn(h.unread) : '';
    if (!card) return;
    card.innerHTML = '';
    if (!on || !h.unread || !h.last) return;
    var hd = el('div', null, 'gs-sh'); hd.appendChild(el('span', 'Setu Talk'));
    var all = el('button', 'সব ›'); all.type = 'button'; all.onclick = open; hd.appendChild(all);
    var b = el('button', null, 'st-card'); b.type = 'button'; b.onclick = open;
    b.innerHTML = '<span class="st-ic"><svg viewBox="0 0 24 24"><path d="M3 5h12v8H8l-4 3V5z"/><path d="M15 9h6v8l-3-2h-6v-2"/></svg></span>';
    var tx = el('span', null, 'st-tx');
    tx.appendChild(el('small', (h.last.name || '') + (h.last.admin ? ' · Admin' : '') + ' · ' + fmt(h.last.at)));
    tx.appendChild(el('b', h.last.body || (h.last.img ? 'ছবি পাঠিয়েছেন' : '')));
    if (h.unread > 1) tx.appendChild(el('span', 'আরও ' + bn(h.unread - 1) + 'টা নতুন মেসেজ'));
    b.appendChild(tx); b.appendChild(el('span', bn(h.unread), 'st-n'));
    card.appendChild(hd); card.appendChild(b);
  }
  window.talkHome = function () {
    if (!currentUser || !SB.hasSession()) return;
    SB.rpc('chat_home', {}).then(function (h) { tk.home = h || null; paintHome(); }, function (e) {
      if (missing(e)) { tk.home = null; paintHome(); }       // SQL v255 not run yet: tile stays hidden
    });
  };

  // ---------------------------------------------------------------- feed
  function merge(list) {
    (list || []).forEach(function (m) {
      if (!tk.byId[m.id]) tk.msgs.push(m); else tk.msgs[tk.msgs.indexOf(tk.byId[m.id])] = m;
      tk.byId[m.id] = m; if (m.id > tk.last) tk.last = m.id;
    });
    tk.msgs.sort(function (a, b) { return a.id - b.id; });
    if (tk.msgs.length) tk.oldest = tk.msgs[0].id;
  }
  function atEnd() { return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 80; }
  function toEnd() { window.scrollTo(0, document.documentElement.scrollHeight); }
  function load(first) {
    if (first) { tk.msgs = []; tk.byId = {}; tk.last = 0; tk.since = null; tk.oldest = null; tk.noOlder = false; $('tkList').innerHTML = '<div class="tk-empty">লোড হচ্ছে…</div>'; }
    var end = first || atEnd(), before = tk.last;
    return SB.rpc('chat_feed', { p_after: tk.last, p_since: tk.since }).then(function (f) {
      f = f || {};
      tk.since = f.now; tk.me = f.me || {}; if (f.gp) tk.gp = f.gp; tk.settings = f.settings || {}; tk.pinned = f.pinned || [];
      merge(f.msgs);
      render();
      if (first || (end && tk.last !== before)) toEnd();
      markRead();
    }, function (e) {
      if (missing(e)) { $('tkList').innerHTML = '<div class="tk-empty">Setu Talk এখনো চালু হয়নি। Admin-কে জানান।</div>'; return; }
      if (first) $('tkList').innerHTML = '<div class="tk-empty">' + errText(e) + '</div>';
    });
  }
  function loadOlder() {
    if (!tk.oldest) return;
    var h = document.documentElement.scrollHeight;
    SB.rpc('chat_feed', { p_older_than: tk.oldest }).then(function (f) {
      var o = (f && f.older) || []; if (!o.length) tk.noOlder = true;
      merge(o); render(); window.scrollTo(0, document.documentElement.scrollHeight - h + window.scrollY);
    }, function (e) { showStatus(errText(e), 'error'); });
  }
  function markRead() {
    if (curSection !== 'talk' || !tk.last || tk.last <= tk.readSent) return;
    tk.readSent = tk.last;
    SB.rpc('chat_read', { p_last_id: tk.last }).then(function () {
      if (tk.home) { tk.home.unread = 0; paintHome(); }
    }, function () { tk.readSent = 0; });
  }

  function linkify(box, text) {
    var re = /(https?:\/\/[^\s<>"]+)/g, last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) box.appendChild(document.createTextNode(text.slice(last, m.index)));
      var a = el('a', m[1]); a.href = m[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.appendChild(a);
      last = m.index + m[1].length;
    }
    if (last < text.length) box.appendChild(document.createTextNode(text.slice(last)));
  }
  function imgInto(holder, path) {
    var im = el('img'); im.alt = 'ছবি';
    holder.appendChild(im);
    var p = tk.urls[path] ? Promise.resolve(tk.urls[path]) : SB.photos.blob(path).then(function (b) { tk.urls[path] = URL.createObjectURL(b); return tk.urls[path]; });
    p.then(function (u) { im.src = u; }, function () { holder.textContent = 'ছবি খোলা গেল না'; });
    holder.onclick = function (ev) { ev.stopPropagation(); if (im.src) { $('tkBigImg').src = im.src; $('tkBig').classList.add('show'); } };
  }
  function bubble(m) {
    if (m.del || (m.hidden && !m.mine)) return el('div', m.del ? 'Admin একটি মেসেজ মুছে দিয়েছেন' : 'এই মেসেজটা Admin দেখছেন', 'tk-del');
    var d = el('div', null, 'tk-m' + (m.mine ? ' me' : '') + (m.admin ? ' adm' : ''));
    if (!m.mine) {
      var n = el('div', null, 'tk-n'); n.appendChild(document.createTextNode(m.name || ''));
      if (m.admin) n.appendChild(el('span', 'Admin', 'tk-tag'));
      d.appendChild(n);
    }
    if (m.reply) {
      var q = el('div', null, 'tk-q'); q.appendChild(el('b', (m.reply.name || '') + (m.reply.admin ? ' · Admin' : '')));
      q.appendChild(el('span', m.reply.body || 'মুছে ফেলা মেসেজ'));
      q.onclick = function (ev) { ev.stopPropagation(); var x = document.querySelector('[data-mid="' + m.reply.id + '"]'); if (x) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
      d.appendChild(q);
    }
    if (m.body) { var b = el('div', null, 'tk-b'); linkify(b, m.body); d.appendChild(b); }
    if (m.img) { var h = el('div', null, 'tk-img'); imgInto(h, m.img); d.appendChild(h); }
    else if (m.img_gone) d.appendChild(el('div', 'পুরোনো ছবি সরানো হয়েছে', 'tk-gone'));
    d.appendChild(el('div', fmt(m.at), 'tk-t'));
    d.onclick = function (ev) { if (ev.target.closest('a')) return; menu(m); };
    return d;
  }
  // tap on a message: উত্তর দিন · Admin-কে জানাও (others' supervisor messages)
  function menu(m) {
    var box = $('tkMenu'), list = $('tkMenuList'); list.innerHTML = '';
    function item(t, fn, cls) { var b = el('button', t, cls || ''); b.type = 'button'; b.onclick = function () { box.classList.remove('show'); fn(); }; list.appendChild(b); }
    var canWrite = $('tkBar').style.display !== 'none';
    if (canWrite) item('উত্তর দিন', function () { setReply(m); });
    if (m.body) item('লেখাটা কপি করুন', function () { try { navigator.clipboard.writeText(m.body); showStatus('কপি হয়েছে।', 'success'); } catch (e) {} });
    if (!m.mine && !m.admin) item('Admin-কে জানাও (খারাপ / কাজের বাইরের কথা)', function () {
      askYesNo({ icon: '⚑', title: 'এই মেসেজটা Admin-কে জানাবেন?', msg: '৩ জন জানালে মেসেজটা লুকিয়ে যাবে, Admin দেখে ঠিক করবেন।', yes: 'জানাও', no: 'না' })
        .then(function (y) {
          if (!y) return;
          SB.rpc('chat_report', { p_id: m.id }).then(function () { showStatus('Admin-কে জানানো হয়েছে।', 'success'); load(false); },
            function (e) { showStatus(errText(e), 'error'); });
        });
    }, 'bad');
    if (!list.childNodes.length) return;
    item('বাতিল', function () {}, 'ghost');
    box.classList.add('show');
  }
  function setReply(m) {
    tk.reply = m || null;
    $('tkReply').style.display = m ? '' : 'none';
    if (m) { $('tkReplyName').textContent = (m.name || '') + (m.admin ? ' · Admin' : ''); $('tkReplyText').textContent = m.body || 'ছবি'; $('tkText').focus(); }
  }
  $('tkReplyX').addEventListener('click', function () { setReply(null); });
  $('tkMenu').addEventListener('click', function (e) { if (e.target === $('tkMenu')) $('tkMenu').classList.remove('show'); });

  // ---------------------------------------------------------------- phone notifications (SQL v256)
  function unb64u(s) {
    s = String(s || '').replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
    var bin = atob(s), out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out;
  }
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function isIos() { return /iPhone|iPad|iPod/.test(navigator.userAgent); }
  function standalone() { return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function pushKey() {
    if (tk.push.key !== undefined) return Promise.resolve(tk.push.key);
    return SB.rpc('push_public_key', {}).then(function (k) { tk.push.key = k || null; return tk.push.key; }, function () { tk.push.key = null; return null; });
  }
  function currentSub() {
    if (!pushSupported()) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (r) { return r ? r.pushManager.getSubscription() : null; }).catch(function () { return null; });
  }
  function saveSub(sub, all) {
    var j = sub.toJSON();
    return SB.rpc('push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_all: all == null ? null : !!all })
      .then(function (r) { tk.push.on = true; tk.push.all = !!(r && r.all); });
  }
  function turnOn() {
    pushKey().then(function (key) {
      if (!key) throw new Error('Admin এখনো নোটিফিকেশন চালু করেননি।');
      return Notification.requestPermission().then(function (p) {
        if (p !== 'granted') throw new Error('নোটিফিকেশন বন্ধ করা আছে। Chrome-এর ⋮ → Settings → Notifications থেকে Gram Setu-কে Allow করুন।');
        return navigator.serviceWorker.ready;
      }).then(function (reg) {
        return reg.pushManager.getSubscription().then(function (old) {
          return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
        });
      }).then(function (sub) { return saveSub(sub, null); });
    }).then(function () { showStatus('নোটিফিকেশন চালু হয়েছে। Admin মেসেজ দিলে ফোনে আসবে।', 'success'); paintNotif(); },
            function (e) { showStatus(errText(e), 'error'); paintNotif(); });
  }
  function paintNotif() {
    var box = $('tkNotif'); box.innerHTML = ''; box.style.display = 'none';
    if (!pushSupported()) {
      if (isIos() && !standalone()) { box.style.display = ''; box.appendChild(el('span', 'iPhone-এ নোটিফিকেশন পেতে: Share → "Add to Home Screen" করে সেখান থেকে খুলুন।')); }
      return;
    }
    pushKey().then(function (key) {
      if (!key) return;
      return currentSub().then(function (sub) {
        box.style.display = '';
        if (Notification.permission === 'denied') { box.appendChild(el('span', 'নোটিফিকেশন বন্ধ করা আছে। Chrome-এর ⋮ → Settings → Notifications থেকে Gram Setu-কে Allow করুন।')); return; }
        if (!sub || Notification.permission !== 'granted') {
          box.appendChild(el('span', 'অ্যাপ বন্ধ থাকলেও Admin-এর মেসেজ ফোনে পেতে'));
          var b = el('button', 'নোটিফিকেশন চালু করুন', 'tk-nb'); b.type = 'button'; b.onclick = turnOn; box.appendChild(b);
          return;
        }
        // keep this phone linked to the person logged in now (another login on the same phone)
        saveSub(sub, null).then(function () {
          box.innerHTML = '';
          var l = el('label', null, 'tk-nall'); var c = el('input'); c.type = 'checkbox'; c.checked = tk.push.all;
          c.onchange = function () { saveSub(sub, c.checked).then(function () { showStatus(c.checked ? 'সব মেসেজে নোটিফিকেশন আসবে।' : 'শুধু Admin-এর মেসেজে নোটিফিকেশন আসবে।', 'success'); }); };
          l.appendChild(c); l.appendChild(document.createTextNode(' নোটিফিকেশন চালু · সুপারভাইজারদের মেসেজেও'));
          box.appendChild(l);
        }, function () { box.style.display = 'none'; });
      });
    });
  }
  // ask the Worker to notify the phones for a new message (more calls while it says "left")
  function notify(ids, round) {
    if (!SB.push || !ids.length || (round || 0) > 8) return;
    SB.push(ids).then(function (r) { if (r && r.left && r.left.length) notify(r.left, (round || 0) + 1); }, function () {});
  }

  function render() {
    var list = $('tkList'), pin = $('tkPin');
    // pinned (Admin's important messages) on top
    pin.innerHTML = '';
    (tk.pinned || []).forEach(function (p) {
      var b = el('button', null, 'tk-pin'); b.type = 'button';
      b.appendChild(el('b', 'Pin')); b.appendChild(el('span', p.body || 'ছবি'));
      b.onclick = function () { var x = document.querySelector('[data-mid="' + p.id + '"]'); if (x) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
      pin.appendChild(b);
    });
    list.innerHTML = '';
    if (tk.me.banned) { list.appendChild(el('div', 'Admin আপনাকে Setu Talk থেকে বন্ধ রেখেছেন।', 'tk-empty')); paintBar(); return; }
    if (tk.oldest && !tk.noOlder && tk.msgs.length >= 60) {
      var mo = el('button', 'আগের মেসেজ', 'tk-older'); mo.type = 'button'; mo.onclick = loadOlder; list.appendChild(mo);
    }
    if (!tk.msgs.length) list.appendChild(el('div', 'এখনো কোনো মেসেজ নেই। প্রথম মেসেজটা আপনিই লিখুন।', 'tk-empty'));
    var lastDay = '';
    tk.msgs.forEach(function (m) {
      var dl = dayLabel(m.at);
      if (dl !== lastDay) { list.appendChild(el('div', dl, 'tk-day')); lastDay = dl; }
      var b = bubble(m); b.setAttribute('data-mid', m.id); list.appendChild(b);
    });
    paintBar();
  }
  // bottom bar: write box, or why it is closed
  function paintBar() {
    var s = tk.settings || {}, me = tk.me || {}, why = '';
    if (me.banned) why = 'Admin আপনাকে Setu Talk থেকে বন্ধ রেখেছেন।';
    else if (s.enabled === false) why = 'Setu Talk এখন বন্ধ আছে।';
    else if (s.admin_only) why = '<b>শুধু Admin লিখতে পারবেন</b>Admin এখন গ্রুপটা বন্ধ রেখেছেন। মেসেজ পড়া যাবে।';
    else if (me.muted_until) why = '<b>আপনি এখন লিখতে পারবেন না</b>' + fmt(me.muted_until) + ' পর্যন্ত। মেসেজ পড়া যাবে।';
    $('tkLock').innerHTML = why; $('tkLock').style.display = why ? '' : 'none';
    $('tkBar').style.display = why ? 'none' : '';
    $('tkPhotoBtn').style.display = s.images === false ? 'none' : '';
  }
  window.talkTitle = function () {
    return { t: 'Setu Talk', sub: (currentUser && currentUser.gp ? currentUser.gp + ' · ' : '') + 'Admin ও সব সুপারভাইজার' };
  };
  function poll() {
    clearTimeout(tk.timer);
    tk.timer = setTimeout(function () {
      if (curSection === 'talk' && document.visibilityState === 'visible') load(false).then(poll, poll); else tk.timer = null;
    }, POLL_MS);
  }
  window.openTalkPage = function () { load(true); poll(); paintNotif(); };
  function open() { setSection('talk'); }
  window.openTalk = open;

  // ---------------------------------------------------------------- compose
  function shrink(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { res(img); }; img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('এই ছবিটা খোলা গেল না।')); };
      img.src = url;
    }).then(function (img) {
      var tries = [[1400, 0.7], [1280, 0.6], [1100, 0.55], [960, 0.5], [800, 0.45]], i = 0;
      function next() {
        var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, tries[i][0] / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
        var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
        return new Promise(function (r) { c.toBlob(r, 'image/jpeg', tries[i][1]); }).then(function (b) {
          if (!b) throw new Error('এই phone-এ ছবি ছোট করা গেল না।');
          if (b.size <= MAX_KB * 1024 || i === tries.length - 1) return b;
          i++; return next();
        });
      }
      return next();
    });
  }
  $('tkFile').addEventListener('change', function () {
    var f = this.files && this.files[0]; this.value = ''; if (!f) return;
    shrink(f).then(function (b) {
      tk.img = b; tk.imgKb = Math.round(b.size / 1024);
      $('tkPrevImg').src = URL.createObjectURL(b); $('tkPrev').style.display = '';
    }, function (e) { showStatus(errText(e), 'error'); });
  });
  $('tkPrevX').addEventListener('click', function () { tk.img = null; $('tkPrev').style.display = 'none'; });
  function grow() { var t = $('tkText'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 120) + 'px'; }
  $('tkText').addEventListener('input', grow);
  function send() {
    var text = $('tkText').value.trim(); if (tk.busy) return;
    if (!text && !tk.img) return;
    if (text.length > 1000) { showStatus(ERR.TOO_LONG, 'error'); return; }
    tk.busy = true; $('tkSend').disabled = true;
    var path = null, up = Promise.resolve();
    if (tk.img) {
      if (!tk.gp) { showStatus('আবার চেষ্টা করুন।', 'error'); tk.busy = false; $('tkSend').disabled = false; return; }
      path = tk.gp + '/' + SB.userId() + '/r2c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.jpg';
      up = SB.photos.upload(path, tk.img);
    }
    up.then(function () { return SB.rpc('chat_send', { p_body: text || null, p_image_path: path, p_image_kb: path ? tk.imgKb : null, p_reply_to: tk.reply ? tk.reply.id : null }); })
      .then(function (m) {
        $('tkText').value = ''; grow(); tk.img = null; $('tkPrev').style.display = 'none';
        setReply(null);
        merge([m]); render(); toEnd(); tk.readSent = 0; markRead(); notify([m.id]);
      }, function (e) { showStatus(errText(e), 'error'); if (e && /MUTED|ADMIN_ONLY|CHAT_OFF|CHAT_BANNED|NO_IMAGES/.test(e.code || e.message || '')) load(false); })
      .then(function () { tk.busy = false; $('tkSend').disabled = false; });
  }
  $('tkSend').addEventListener('click', send);
  $('tkBig').addEventListener('click', function () { $('tkBig').classList.remove('show'); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (curSection === 'talk') { load(false); poll(); } else window.talkHome();
  });
  // Home: refresh the card now and then while the app is open
  setInterval(function () { if (curSection === 'home' && document.visibilityState === 'visible') window.talkHome(); }, 60000);
  // opened from a notification: ./?talk=1, or the open app gets a message from the service worker
  function goTalkWhenReady(n) {
    if (currentUser && SB.hasSession()) { open(); return; }
    if ((n || 0) < 60) setTimeout(function () { goTalkWhenReady((n || 0) + 1); }, 500);
  }
  if (/[?&]talk=1/.test(location.search)) {
    goTalkWhenReady(0);
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.setuTalk) goTalkWhenReady(0); });
})();
