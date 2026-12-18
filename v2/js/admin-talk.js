/* =====================================================================
   Admin panel — "Setu Talk" tab (SQL v255): group chat of each GP.
   Everyone of the GP (supervisors + GP Admin + Super Admin) is in it.
   The Admin can write (text, link, one photo, pin), delete / bring back
   any message, mute or ban a supervisor, and switch the group on/off,
   Admin only, and supervisor photos.
   Photos go to Cloudflare R2 through the gramg-photo Worker (same route
   as account copy photos, file name r2c…). Old supervisor photos (90 days)
   and photos of deleted messages (7 days) are removed when this page opens.
   New messages: asked every 8 seconds while this page is open.
   All checks are in the database (admin_chat_* use private.require_admin_gp).
   ===================================================================== */
(function () {
  'use strict';
  var SB = window.GramgSB;
  function $(id) { return document.getElementById(id); }
  if (!$('tab-talk') || !SB) return;

  var POLL_MS = 8000, MAX_KB = 580;
  var tk = { gp: null, msgs: [], byId: {}, last: 0, since: null, super: false, settings: null, members: [], img: null, imgKb: 0,
             urls: {}, timer: null, seq: 0, busy: false, oldest: null, cleaned: {}, reply: null };

  // ---------------------------------------------------------------- helpers
  function el(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function loading(text) { $('loadingText').textContent = text || 'Loading...'; $('loading').classList.toggle('show', !!text); }
  function status(msg, kind) { var s = $('status'); s.textContent = msg || ''; s.className = 'status' + (msg ? ' show ' + (kind || 'info') : ''); }
  function missing(e) { return e && (e.status === 404 || /admin_chat_/.test(e.message || '')); }
  var SETUP = 'Run supabase/2026-12-09_setu_talk_v255.sql in Supabase → SQL Editor first.';
  function errText(e) {
    if (missing(e)) return SETUP;
    var map = { NOT_AUTHORIZED: 'You are not allowed to do this.', NOT_FOUND: 'Not found. Refresh.', EMPTY: 'Write something or add a photo.',
                TOO_LONG: 'At most 1000 characters.', NO_AADHAAR: 'An Aadhaar number cannot be written here.',
                BAD_IMAGE: 'Photo upload problem. Add the photo again.', BAD_INPUT: 'The input is not valid.',
                PHOTO_TOO_BIG: 'The photo is too big.', PUSH_NOT_SET: 'Phone notifications: the 2 secret keys are not in the Worker yet.', NETWORK: 'Could not reach the server. Check the internet connection.' };
    return map[e && e.code] || (e && e.hint) || (e && e.message) || String(e);
  }
  function ask(msg, yes) {
    return new Promise(function (res) {
      var box = $('askBox'), y = $('askYes'), n = $('askNo');
      $('askMsg').textContent = msg; y.textContent = yes || 'Yes'; y.className = 'btn-danger';
      function done(v) { box.classList.remove('show'); y.onclick = n.onclick = box.onclick = null; res(v); }
      y.onclick = function () { done(true); }; n.onclick = function () { done(false); };
      box.onclick = function (e) { if (e.target === box) done(false); };
      box.classList.add('show'); y.focus();
    });
  }
  function fmt(s) {
    if (!s) return '';
    var d = new Date(s), today = new Date().toDateString() === d.toDateString();
    var t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return today ? t : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) + ' ' + t;
  }
  function gp() { return Number($('tkGp').value) || null; }
  function copyGps() {
    var src = $('phGp'), dst = $('tkGp'), keep = dst.value;
    dst.innerHTML = src.innerHTML; dst.disabled = src.disabled;
    dst.value = keep || src.value; if (!dst.value) dst.value = src.value;
  }
  function shown() { return !$('tab-talk').classList.contains('hidden') && document.visibilityState === 'visible'; }
  // text with clickable links (no HTML from the message is ever used)
  function linkify(box, text) {
    var re = /(https?:\/\/[^\s<>"]+)/g, last = 0, m;
    while ((m = re.exec(text))) {
      if (m.index > last) box.appendChild(document.createTextNode(text.slice(last, m.index)));
      var a = el('a', m[1]); a.href = m[1]; a.target = '_blank'; a.rel = 'noopener noreferrer'; box.appendChild(a);
      last = m.index + m[1].length;
    }
    if (last < text.length) box.appendChild(document.createTextNode(text.slice(last)));
  }
  function imgUrl(path) {
    if (tk.urls[path]) return Promise.resolve(tk.urls[path]);
    return SB.photos.blob(path).then(function (b) { tk.urls[path] = URL.createObjectURL(b); return tk.urls[path]; });
  }

  // ---------------------------------------------------------------- feed
  function merge(list) {
    (list || []).forEach(function (m) {
      if (!tk.byId[m.id]) tk.msgs.push(m);
      tk.byId[m.id] = m;
      var i = tk.msgs.findIndex(function (x) { return x.id === m.id; }); if (i >= 0) tk.msgs[i] = m;
      if (m.id > tk.last) tk.last = m.id;
    });
    tk.msgs.sort(function (a, b) { return a.id - b.id; });
    if (tk.msgs.length) tk.oldest = tk.msgs[0].id;
  }
  function reset() { tk.msgs = []; tk.byId = {}; tk.last = 0; tk.since = null; tk.oldest = null; }

  function load(full) {
    var g = gp(); if (!g) return;
    var my = ++tk.seq;
    if (full) { reset(); loading('Loading Setu Talk...'); }
    Promise.all([SB.rpc('admin_chat_feed', { p_gp_id: g, p_after: tk.last, p_since: tk.since }),
                 full ? SB.rpc('admin_chat_members', { p_gp_id: g }) : null]).then(function (r) {
      if (my !== tk.seq) return;
      $('tkSetup').textContent = '';
      var f = r[0] || {};
      tk.gp = g; tk.since = f.now; tk.super = !!f.super; tk.settings = f.settings || {};
      var atEnd = isAtEnd();
      var before = tk.last;
      merge(f.msgs);
      if (r[1]) { tk.members = r[1].members || []; renderMembers(); renderUse(r[1]); cleanImages(g); }
      renderSettings(); render(full || (atEnd && tk.last !== before));
    }, function (e) {
      if (e.authLost || my !== tk.seq) return;
      if (missing(e)) { $('tkSetup').textContent = SETUP; reset(); render(true); return; }
      if (full) status(errText(e), 'err');
    }).then(function () { if (full) loading(''); });
  }
  function loadOlder() {
    var g = gp(); if (!g || !tk.oldest) return;
    SB.rpc('admin_chat_feed', { p_gp_id: g, p_older_than: tk.oldest }).then(function (f) {
      var o = (f && f.older) || [];
      if (!o.length) { tk.noOlder = true; render(false); return; }
      var feed = $('tkFeed'), h = feed.scrollHeight;
      merge(o); render(false); feed.scrollTop = feed.scrollHeight - h;
    }, function (e) { status(errText(e), 'err'); });
  }
  function isAtEnd() { var f = $('tkFeed'); return f.scrollHeight - f.scrollTop - f.clientHeight < 60; }

  function render(scroll) {
    var feed = $('tkFeed'), showDel = $('tkShowDel').checked;
    feed.innerHTML = '';
    if (tk.oldest && !tk.noOlder && tk.msgs.length >= 50) {
      var mo = el('button', 'Older messages', 'btn-light btn-small'); mo.type = 'button'; mo.style.alignSelf = 'center'; mo.onclick = loadOlder;
      feed.appendChild(mo);
    }
    var list = tk.msgs.filter(function (m) { return showDel || !m.del; });
    if (!list.length) feed.appendChild(el('div', 'No messages yet. Write the first one below.', 'muted'));
    list.forEach(function (m) { feed.appendChild(row(m)); });
    if (scroll) feed.scrollTop = feed.scrollHeight;
  }
  function row(m) {
    var d = el('div', null, 'tk-m' + (m.admin ? ' adm' : '') + (m.del ? ' del' : '') + (m.hidden && !m.del ? ' hid' : ''));
    d.setAttribute('data-mid', m.id);
    var h = el('div', null, 'tk-h');
    h.appendChild(el('b', m.name || '—'));
    if (m.admin) h.appendChild(el('span', 'Admin', 'tk-tag'));
    h.appendChild(el('span', fmt(m.at)));
    if (m.pin) h.appendChild(el('span', 'Pinned', 'pill tk-mute'));
    if (m.reports) h.appendChild(el('span', 'Reported ' + m.reports, 'pill tk-ban'));
    d.appendChild(h);
    if (m.reply) {
      var q = el('div', null, 'tk-q'); q.appendChild(el('b', (m.reply.name || '—') + (m.reply.admin ? ' · Admin' : '')));
      q.appendChild(el('span', m.reply.body == null ? '(deleted message)' : (m.reply.body || 'photo')));
      q.onclick = function () { var x = document.querySelector('#tkFeed [data-mid="' + m.reply.id + '"]'); if (x) x.scrollIntoView({ block: 'center', behavior: 'smooth' }); };
      d.appendChild(q);
    }
    if (m.body) { var b = el('div', null, 'tk-b'); linkify(b, m.body); d.appendChild(b); }
    if (m.img) {
      var im = el('img', null, 'tk-img'); im.alt = 'photo';
      imgUrl(m.img).then(function (u) { im.src = u; }, function () { im.replaceWith(el('div', '(photo could not be loaded)', 'muted')); });
      im.onclick = function () { if (im.src) { $('tkBigImg').src = im.src; $('tkBig').classList.add('show'); } };
      d.appendChild(im);
    } else if (m.img_gone) d.appendChild(el('div', '(old photo removed)', 'muted'));
    if (m.del) d.appendChild(el('div', 'Deleted' + (m.del_by ? ' by ' + m.del_by : '') + (m.del_at ? ' · ' + fmt(m.del_at) : ''), 'tk-note'));
    else if (m.hidden) d.appendChild(el('div', 'Hidden from supervisors after 3 reports. Delete it, or press Keep to show it again.', 'tk-note'));
    var a = el('div', null, 'tk-act');
    function btn(t, cls, fn) { var x = el('button', t, cls || 'btn-light'); x.type = 'button'; x.onclick = fn; a.appendChild(x); }
    if (m.del) btn('Bring back', 'btn-light', function () { act('admin_chat_delete', { p_id: m.id, p_undo: true }); });
    else {
      btn('Reply', 'btn-light', function () { setReply(m); });
      if (m.admin && m.members != null) {
        var sb = el('button', 'Seen ' + (m.seen || 0) + ' / ' + m.members, 'btn-light tk-seen'); sb.type = 'button';
        sb.title = 'Supervisors of this GP who opened Setu Talk after this message';
        sb.onclick = function () { seenList(m, d); }; a.appendChild(sb);
      }
      if (m.hidden) btn('Keep', 'btn-light', function () { act('admin_chat_delete', { p_id: m.id, p_undo: true }); });
      btn(m.pin ? 'Unpin' : 'Pin', 'btn-light', function () { act('admin_chat_pin', { p_id: m.id, p_on: !m.pin }); });
      btn('Delete', 'btn-danger', function () {
        ask('Delete this message? Supervisors will see "Admin deleted a message". You can bring it back later.', 'Delete').then(function (y) {
          if (y) act('admin_chat_delete', { p_id: m.id, p_undo: false });
        });
      });
      if (!m.admin) {
        btn('Mute 24 h', 'btn-light', function () { member(m.uid, 'mute_24h', m.name); });
        btn('Ban', 'btn-light', function () { member(m.uid, 'ban', m.name); });
      }
    }
    d.appendChild(a);
    return d;
  }
  // names of supervisors who saw / did not yet see an Admin message
  function seenList(m, box) {
    var old = box.querySelector('.tk-seenbox'); if (old) { old.remove(); return; }
    SB.rpc('admin_chat_unseen', { p_id: m.id }).then(function (r) {
      var w = el('div', null, 'tk-seenbox');
      var s1 = el('div'); s1.appendChild(el('b', 'Seen (' + ((r && r.seen) || []).length + '): ')); s1.appendChild(document.createTextNode(((r && r.seen) || []).join(', ') || '—'));
      var s2 = el('div'); s2.appendChild(el('b', 'Not yet (' + ((r && r.unseen) || []).length + '): ')); s2.appendChild(document.createTextNode(((r && r.unseen) || []).join(', ') || '—'));
      w.appendChild(s1); w.appendChild(s2); box.appendChild(w);
    }, function (e) { status(errText(e), 'err'); });
  }
  function setReply(m) {
    tk.reply = m || null;
    $('tkReplyBar').classList.toggle('hidden', !m);
    if (m) { $('tkReplyName').textContent = 'Reply to ' + (m.name || '—') + (m.admin ? ' · Admin' : ''); $('tkReplyText').textContent = m.body || 'photo'; $('tkText').focus(); }
  }
  $('tkReplyX').addEventListener('click', function () { setReply(null); });
  // ask the Worker to send the phone notifications of new messages (more calls while it says "left")
  function notify(ids, round) {
    if (!SB.push || !ids || !ids.length || (round || 0) > 8) return;
    SB.push(ids).then(function (r) { if (r && r.left && r.left.length) notify(r.left, (round || 0) + 1); },
      function (e) { if (e && e.code === 'PUSH_NOT_SET' && tk.super) status(errText(e), 'err'); });
  }

  function act(fn, args) {
    SB.rpc(fn, args).then(function () { load(false); }, function (e) { status(errText(e), 'err'); });
  }

  // ---------------------------------------------------------------- members + settings
  var MEMBER_TXT = { mute_1h: 'Mute 1 hour', mute_24h: 'Mute 24 hours', mute_7d: 'Mute 7 days', unmute: 'Unmute', ban: 'Ban', unban: 'Unban' };
  function member(uid, action, name) {
    var go = action === 'ban' ? ask('Ban ' + (name || 'this supervisor') + '? They cannot read or write in Setu Talk until you unban.', 'Ban') : Promise.resolve(true);
    go.then(function (y) {
      if (!y) return;
      SB.rpc('admin_chat_member', { p_gp_id: gp(), p_user_id: uid, p_action: action }).then(function () {
        status((name || 'Supervisor') + ': ' + MEMBER_TXT[action] + ' ✓', 'ok');
        return SB.rpc('admin_chat_members', { p_gp_id: gp() }).then(function (r) { tk.members = (r && r.members) || []; renderMembers(); renderUse(r); });
      }, function (e) { status(errText(e), 'err'); });
    });
  }
  function renderMembers() {
    var tb = $('tkMembers'); tb.innerHTML = '';
    if (!tk.members.length) { var tr0 = el('tr'); var td0 = el('td', 'No active supervisors in this GP.', 'muted'); tr0.appendChild(td0); tb.appendChild(tr0); return; }
    tk.members.forEach(function (p) {
      var tr = el('tr');
      var n = el('td'); n.appendChild(el('b', p.name)); if (p.last_seen) n.appendChild(el('div', 'Seen ' + fmt(p.last_seen), 'muted'));
      var st = el('td');
      if (p.banned) st.appendChild(el('span', 'Banned', 'pill tk-ban'));
      else if (p.muted_until) st.appendChild(el('span', 'Muted till ' + fmt(p.muted_until), 'pill tk-mute'));
      else st.appendChild(el('span', 'Can write', 'pill tk-ok'));
      var c = el('td', String(p.msgs30 || 0)); c.title = 'Messages in 30 days'; c.style.textAlign = 'center';
      var ac = el('td'); var sel = el('select');
      var opts = p.banned ? ['unban'] : p.muted_until ? ['unmute', 'mute_7d', 'ban'] : ['mute_1h', 'mute_24h', 'mute_7d', 'ban'];
      sel.appendChild(el('option', 'Action…')); opts.forEach(function (k) { var o = el('option', MEMBER_TXT[k]); o.value = k; sel.appendChild(o); });
      sel.onchange = function () { var v = sel.value; sel.selectedIndex = 0; if (v && MEMBER_TXT[v]) member(p.user_id, v, p.name); };
      ac.appendChild(sel);
      [n, st, c, ac].forEach(function (x) { tr.appendChild(x); });
      tb.appendChild(tr);
    });
  }
  function renderUse(r) {
    if (!r) return;
    var box = $('tkUse'); box.innerHTML = '';
    box.appendChild(el('div', 'This month: ' + (r.month_msgs || 0) + ' messages · ' + (r.month_imgs || 0) + ' photos'));
    box.appendChild(el('div', 'Photos kept in R2: ' + Math.round((r.img_kb || 0) / 102.4) / 10 + ' MB'));
    box.appendChild(el('div', 'All messages: ' + (r.total_msgs || 0) + ' · chat table in database ≈ ' + Math.round((r.db_bytes || 0) / 104857.6) / 10 + ' MB (all GPs)'));
    box.appendChild(el('div', 'Supervisor photos are removed after 90 days, photos of deleted messages after 7 days.', 'muted'));
  }
  function renderSettings() {
    var s = tk.settings || {};
    $('tkOn').checked = s.enabled !== false; $('tkAdminOnly').checked = !!s.admin_only; $('tkImages').checked = s.images !== false;
    $('tkAllWrap').classList.toggle('hidden', !tk.super || ($('tkGp').options.length < 2));
  }
  function saveSettings() {
    var g = gp(); if (!g) return;
    SB.rpc('admin_chat_settings', { p_gp_id: g, p_enabled: $('tkOn').checked, p_admin_only: $('tkAdminOnly').checked, p_images: $('tkImages').checked })
      .then(function (s) {
        tk.settings = s || tk.settings; renderSettings();
        status('Setu Talk: ' + (tk.settings.enabled === false ? 'group off' : tk.settings.admin_only ? 'Admin only ✓' : 'everyone can write ✓'), 'ok');
      }, function (e) { status(errText(e), 'err'); renderSettings(); });
  }
  ['tkOn', 'tkAdminOnly', 'tkImages'].forEach(function (id) { $(id).addEventListener('change', saveSettings); });

  // old photos → removed from R2 (once per GP per page load)
  function cleanImages(g) {
    if (tk.cleaned[g]) return; tk.cleaned[g] = true;
    SB.rpc('admin_chat_old_images', { p_gp_id: g }).then(function (paths) {
      paths = (paths || []).slice(0, 100); if (!paths.length) return;
      return SB.photos.remove(paths).then(function () { return SB.rpc('admin_chat_images_purged', { p_gp_id: g, p_paths: paths }); });
    }).catch(function () {});
  }

  // ---------------------------------------------------------------- compose
  function count() { $('tkCount').textContent = $('tkText').value.length + ' / 1000'; }
  $('tkText').addEventListener('input', count);
  $('tkText').addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });

  function loadImage(file) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () { res({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); rej(new Error('This photo could not be opened.')); };
      img.src = url;
    });
  }
  function jpeg(img, side, q) {
    var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, side / Math.max(w, h));
    w = Math.round(w * k); h = Math.round(h * k);
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
    return new Promise(function (res) { c.toBlob(res, 'image/jpeg', q); });
  }
  // tutorial screenshots must stay readable: big side 1800 px, at most ~580 KB
  function shrink(file) {
    return loadImage(file).then(function (o) {
      var tries = [[1800, 0.82], [1800, 0.7], [1600, 0.65], [1400, 0.6], [1200, 0.55], [1000, 0.5]], i = 0;
      function next() {
        return jpeg(o.img, tries[i][0], tries[i][1]).then(function (b) {
          if (!b) throw new Error('This browser could not make the photo smaller.');
          if (b.size <= MAX_KB * 1024 || i === tries.length - 1) { URL.revokeObjectURL(o.url); return b; }
          i++; return next();
        });
      }
      return next();
    });
  }
  $('tkFile').addEventListener('change', function () {
    var f = this.files && this.files[0]; this.value = ''; if (!f) return;
    loading('Making the photo smaller...');
    shrink(f).then(function (b) {
      if (b.size > 600 * 1024) throw new Error('The photo is still too big. Crop it and try again.');
      tk.img = b; tk.imgKb = Math.round(b.size / 1024);
      $('tkPrevImg').src = URL.createObjectURL(b); $('tkPrevInfo').textContent = tk.imgKb + ' KB';
      $('tkPrev').classList.remove('hidden');
    }).catch(function (e) { status(e.message || String(e), 'err'); }).then(function () { loading(''); });
  });
  $('tkPrevX').addEventListener('click', function () { tk.img = null; $('tkPrev').classList.add('hidden'); });

  function send() {
    var g = gp(), text = $('tkText').value.trim(); if (!g || tk.busy) return;
    if (!text && !tk.img) { status('Write something or add a photo.', 'err'); return; }
    var gps = [g];
    if (tk.super && $('tkAll').checked) gps = [].map.call($('tkGp').options, function (o) { return Number(o.value); }).filter(Boolean);
    var go = gps.length > 1 ? ask('Send this to all ' + gps.length + ' GPs?', 'Send') : Promise.resolve(true);
    go.then(function (y) {
      if (!y) return;
      tk.busy = true; $('tkSend').disabled = true;
      var path = null, up = Promise.resolve();
      if (tk.img) {
        path = g + '/' + SB.userId() + '/r2c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8) + '.jpg';
        loading('Uploading the photo...');
        up = SB.photos.upload(path, tk.img);
      }
      up.then(function () {
        loading('');
        return SB.rpc('admin_chat_send', { p_gp_ids: gps, p_body: text || null, p_image_path: path, p_image_kb: path ? tk.imgKb : null, p_pin: $('tkPin').checked,
                                           p_reply_to: tk.reply && gps.length === 1 ? tk.reply.id : null });
      }).then(function (r) {
        var n = (r && r.sent) || 0;
        $('tkText').value = ''; count(); $('tkPin').checked = false; $('tkAll').checked = false;
        tk.img = null; $('tkPrev').classList.add('hidden'); setReply(null);
        notify((r && r.ids) || []);
        if (n > 1) status('Sent to ' + n + ' GPs ✓', 'ok');
        load(false); setTimeout(function () { $('tkFeed').scrollTop = $('tkFeed').scrollHeight; }, 400);
      }).catch(function (e) { loading(''); status(errText(e), 'err'); })
        .then(function () { tk.busy = false; $('tkSend').disabled = false; });
    });
  }
  $('tkSend').addEventListener('click', send);
  $('tkShowDel').addEventListener('change', function () { render(true); });
  $('tkBig').addEventListener('click', function () { $('tkBig').classList.remove('show'); });

  // ---------------------------------------------------------------- phone notifications (SQL v256)
  // Super Admin makes the keys once, here in the browser: the public key goes to Supabase,
  // the private key + PUSH_KEY are shown once to paste into the gramg-photo Worker as Secrets.
  function b64u(buf) { var b = ''; new Uint8Array(buf).forEach(function (x) { b += String.fromCharCode(x); }); return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64u(t) { t = String(t || '').replace(/-/g, '+').replace(/_/g, '/'); while (t.length % 4) t += '='; var bin = atob(t), o = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i); return o; }
  function hex(buf) { return [].map.call(new Uint8Array(buf), function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }
  function pushOk() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext; }

  function pushLoad() {
    SB.rpc('admin_push_status', {}).then(paintPush, function (e) {
      var box = $('tkPushInfo'); box.textContent = missing(e) || (e && e.status === 404) ? 'Run supabase/2026-12-09_setu_talk_push_v256.sql first.' : errText(e);
    });
  }
  function paintPush(st) {
    st = st || {}; tk.pushSt = st;
    var info = $('tkPushInfo'); info.innerHTML = '';
    if (!st.ready) info.appendChild(el('div', st.super ? 'Not set up yet. Press "Set up" once.' : 'Not set up yet. The Super Admin sets it up once.'));
    else {
      info.appendChild(el('div', 'Ready · ' + (st.phones || 0) + ' phone(s) / browser(s) turned on'));
      if (st.set_at) info.appendChild(el('div', 'Keys made ' + fmt(st.set_at), 'muted'));
    }
    $('tkPushSetup').classList.toggle('hidden', !st.super);
    $('tkPushSetup').textContent = st.ready ? 'Make new keys' : 'Set up';
    paintMine();
  }
  function setup() {
    var again = tk.pushSt && tk.pushSt.ready;
    (again ? ask('Make new keys? Every phone has to turn notifications on again, and you must paste the 2 new secrets into the Worker.', 'Make new keys') : Promise.resolve(true)).then(function (y) {
      if (!y) return;
      var pushKey, jwk;
      crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']).then(function (k) {
        return crypto.subtle.exportKey('jwk', k.privateKey);
      }).then(function (j) {
        jwk = JSON.stringify({ kty: 'EC', crv: 'P-256', x: j.x, y: j.y, d: j.d });
        pushKey = b64u(crypto.getRandomValues(new Uint8Array(32)));
        return crypto.subtle.digest('SHA-256', new TextEncoder().encode(pushKey));
      }).then(function (h) {
        var pub = b64u(new Uint8Array([4].concat([].slice.call(unb64u(JSON.parse(jwk).x)), [].slice.call(unb64u(JSON.parse(jwk).y)))));
        return SB.rpc('admin_push_setup', { p_vapid_public: pub, p_key_hash: hex(h) });
      }).then(function () {
        showSecrets(jwk, pushKey); pushLoad();
      }).catch(function (e) { status(errText(e), 'err'); });
    });
  }
  function showSecrets(jwk, key) {
    var box = $('tkPushKeys'); box.innerHTML = ''; box.classList.remove('hidden');
    box.appendChild(el('b', 'Paste these 2 secrets into the Worker now (they are shown only once):'));
    box.appendChild(el('div', 'Cloudflare → Workers & Pages → gramg-photo → Settings → Variables and Secrets → Add → Type: Secret → Deploy.', 'muted'));
    [['VAPID_PRIVATE_JWK', jwk], ['PUSH_KEY', key]].forEach(function (x) {
      var r = el('div', null, 'tk-key');
      r.appendChild(el('b', x[0]));
      var t = el('textarea'); t.readOnly = true; t.value = x[1]; t.rows = 2; r.appendChild(t);
      var c = el('button', 'Copy', 'btn-light btn-small'); c.type = 'button';
      c.onclick = function () { t.select(); (navigator.clipboard ? navigator.clipboard.writeText(x[1]) : Promise.reject()).then(function () { c.textContent = 'Copied ✓'; }, function () { document.execCommand('copy'); c.textContent = 'Copied ✓'; }); };
      r.appendChild(c); box.appendChild(r);
    });
    var done = el('button', 'Done, I pasted both', 'btn-primary btn-small'); done.type = 'button';
    done.onclick = function () { box.innerHTML = ''; box.classList.add('hidden'); };
    box.appendChild(done);
  }
  // this browser (Admin's own PC / phone): notifications for supervisor messages
  function mySub() {
    if (!pushOk()) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration('./').then(function (r) { return r ? r.pushManager.getSubscription() : null; }).catch(function () { return null; });
  }
  function paintMine() {
    var c = $('tkPushMine'), w = $('tkPushMineWrap');
    w.classList.toggle('hidden', !(tk.pushSt && tk.pushSt.ready) || !pushOk());
    $('tkMorningWrap').classList.add('hidden');
    if (w.classList.contains('hidden')) return;
    mySub().then(function (sub) {
      if (!sub || Notification.permission !== 'granted') { c.checked = false; return; }
      SB.rpc('push_mine', { p_endpoint: sub.endpoint }).then(function (r) {
        c.checked = !!(r && r.on);
        // SQL v267: the 8 AM MR fill switch shows only while this browser is on (old DB: no "morning" → hidden)
        var mw = $('tkMorningWrap'); mw.classList.toggle('hidden', !(r && r.on && 'morning' in r));
        $('tkMorning').checked = !!(r && r.morning);
      }, function () { c.checked = false; });
    });
  }
  function toggleMorning() {
    var m = $('tkMorning'), on = m.checked;
    mySub().then(function (sub) {
      if (!sub) throw new Error('Turn on "Notify me on this browser" first.');
      return SB.rpc('push_morning_set', { p_endpoint: sub.endpoint, p_on: on });
    }).then(function () { status(on ? 'সকাল ৮টায় MR fill-এর সংখ্যা এই browser-এ আসবে।' : '8 AM MR fill notification off on this browser.', 'ok'); },
            function (e) { m.checked = !on; status(e.message && !e.code ? e.message : errText(e), 'err'); });
  }
  function toggleMine() {
    var c = $('tkPushMine');
    if (!c.checked) {
      mySub().then(function (sub) { return sub && SB.rpc('push_unsubscribe', { p_endpoint: sub.endpoint }); })
        .then(function () { status('Notifications off on this browser.', 'ok'); pushLoad(); }, function (e) { status(errText(e), 'err'); });
      return;
    }
    SB.rpc('push_public_key', {}).then(function (key) {
      if (!key) throw new Error('Set up phone notifications first.');
      return Notification.requestPermission().then(function (p) {
        if (p !== 'granted') throw new Error('Notifications are blocked for this site in the browser settings.');
        return navigator.serviceWorker.register('./service-worker.js').then(function () { return navigator.serviceWorker.ready; });
      }).then(function (reg) {
        return reg.pushManager.getSubscription().then(function (old) {
          return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key) });
        });
      });
    }).then(function (sub) {
      var j = sub.toJSON();
      return SB.rpc('push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_all: true });
    }).then(function () { status('Notifications on: supervisor messages will show on this browser.', 'ok'); pushLoad(); },
            function (e) { c.checked = false; status(e.message && !e.code ? e.message : errText(e), 'err'); });
  }
  $('tkPushSetup').addEventListener('click', setup);
  $('tkPushMine').addEventListener('change', toggleMine);
  $('tkMorning').addEventListener('change', toggleMorning);
  // a tap on a Setu Talk notification while this page is open → show Setu Talk
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', function (e) {
    if (e.data && e.data.setuTalk) { var b = document.querySelector('.tab[data-tab="talk"]'); if (b) b.click(); }
  });

  // ---------------------------------------------------------------- tab + polling
  function poll() {
    clearTimeout(tk.timer);
    tk.timer = setTimeout(function () { if (shown() && gp() === tk.gp) load(false); poll(); }, POLL_MS);
  }
  document.querySelectorAll('.tab').forEach(function (b) {
    b.addEventListener('click', function () {
      var mine = b.dataset.tab === 'talk';
      $('tab-talk').classList.toggle('hidden', !mine);
      if (mine) { copyGps(); tk.noOlder = false; load(true); poll(); pushLoad(); }
    });
  });
  $('tkGp').addEventListener('change', function () { tk.noOlder = false; load(true); });
  $('tkRefresh').addEventListener('click', function () { tk.noOlder = false; load(true); });
  document.addEventListener('visibilitychange', function () { if (shown() && tk.gp) load(false); });
})();
