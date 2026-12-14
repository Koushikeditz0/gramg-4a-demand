# -*- coding: utf-8 -*-
"""Build the help site: python3 build.py  (writes ../*.html). Content lives in content.py."""
import html, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from content import SECTIONS, GUIDES
OUT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BN = str.maketrans('0123456789', '০১২৩৪৫৬৭৮৯')
bn = lambda n: str(n).translate(BN)
UPDATED = '১৪ ডিসেম্বর ২০২৬'
VER = 'Gram Setu v2.9x · K-Desk 2.10'

def is_wide(sec, img):
    # desktop screenshots (wider than tall) get the full column width
    try:
        from PIL import Image
        w, h = Image.open(os.path.join(OUT, 'img', sec, img + '.webp')).size
        return w > h * 0.9
    except Exception:
        return img.startswith('ad-') or img == 'kd-home'

def strip(s): return re.sub('<[^>]+>', '', s or '')
SEC = {s['id']: s for s in SECTIONS}
GSEC = {}
for s in SECTIONS:
    for g, slugs in s['groups']:
        for sl in slugs: GSEC[sl] = (s, g)
def order(sec): return [sl for g, ss in sec['groups'] for sl in ss]

def head(title, active):
    nav = ''.join('<a href="%s"%s>%s</a>' % (h, ' class="on"' if k == active else '', t) for k, h, t in
                  [('home', 'index.html', 'হোম'), ('sup', 'sup.html', 'Supervisor app'), ('admin', 'admin.html', 'Admin panel'), ('kdesk', 'kdesk.html', 'K-Desk')])
    return '''<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>%s · সহায়তা</title><link rel="icon" href="assets/gs.svg"><link rel="stylesheet" href="assets/site.css?v=1"></head><body>
<header class="top"><div class="in"><a class="brand" href="index.html"><span class="bar"></span>Gram Setu · K-Desk <small>সহায়তা</small></a>
<nav class="nav">%s</nav><div class="sp"></div>
<div class="sbox"><input id="q" type="search" placeholder="খুঁজুন…" autocomplete="off" aria-label="খুঁজুন"><div id="qr" class="qr" hidden></div></div></div></header>''' % (html.escape(title), nav)

FOOT = '''<footer class="foot"><span>%s অনুযায়ী লেখা · হালনাগাদ %s</span><span>শুধু Gram Setu / K-Desk ব্যবহারকারীদের জন্য। লিঙ্ক অন্য কাউকে দেবেন না।</span></footer>
<script src="search.js?v=1"></script><script src="assets/site.js?v=1"></script></body></html>''' % (VER, UPDATED)

def guide_list(sec):
    out = ''
    for g, slugs in sec['groups']:
        out += '<h3>%s</h3><ul class="gl">' % g
        for sl in slugs:
            G = GUIDES[sl]
            out += '<li><a href="%s.html">%s</a><span>%s মিনিট</span></li>' % (sl, G['title'], bn(G['mins']))
        out += '</ul>'
    return out or '<p class="soon">এই অংশের গাইড তৈরি হচ্ছে। খুব শীঘ্রই আসবে।</p>'

def card(sec):
    items = order(sec)[:4]
    lis = ''.join('<li><a href="%s.html">%s</a><span>%s মিনিট</span></li>' % (sl, GUIDES[sl]['short'], bn(GUIDES[sl]['mins'])) for sl in items)
    n = len(order(sec))
    more = '<a class="all" href="%s.html">%sটি গাইড দেখুন →</a>' % (sec['id'], bn(n)) if n else '<span class="soon">গাইড তৈরি হচ্ছে</span>'
    return '''<div class="p"><a class="hd" href="%s.html"><img src="assets/%s.svg" alt=""><div><h3>%s</h3><div class="who">%s</div></div></a>
<p>%s</p><ul>%s</ul>%s</div>''' % (sec['id'], sec['logo'], sec['name'], sec['sub'], sec['desc'], lis, more)

def write(name, s):
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(s)

# ---- home
pop = ['sup-login', 'sup-new-demand', 'sup-passbook', 'admin-send', 'kd-install', 'kd-mrturbo']
write('index.html', head('সহায়তা', 'home') + '''<section class="hero"><div class="in">
<div class="eyebrow">Gram Setu · K-Desk সহায়তা</div>
<h1>কোন কাজ কীভাবে করবেন,<br>ছবি দেখে ধাপে ধাপে শিখুন</h1>
<p class="lead">Supervisor, GP Admin আর K-Desk ব্যবহারকারীদের জন্য সহজ বাংলা গাইড। প্রতিটা ধাপে app-এর আসল পাতার ছবি।</p>
<div class="chips">জনপ্রিয়: %s</div></div></section>
<main class="wide"><h2>আপনি কোনটা ব্যবহার করেন?</h2><div class="prods">%s</div>
<div class="help"><h2>আটকে গেলে</h2><p>গাইডে উত্তর না পেলে স্ক্রিনের ছবি (screenshot) তুলে আপনার GP Admin-কে বা Koushik-কে WhatsApp করুন। কোন পাতায়, কী করতে গিয়ে আটকেছেন, সেটা লিখে দিন।</p></div>
<p class="note">ছবির সব নাম, Job Card আর Account নম্বর নমুনা (dummy)। আসল কারও তথ্য নয়।</p></main>''' % (
    ''.join('<a href="%s.html">%s</a>' % (sl, GUIDES[sl]['short']) for sl in pop), ''.join(card(s) for s in SECTIONS)) + FOOT)

# ---- section pages
for sec in SECTIONS:
    write(sec['id'] + '.html', head(sec['name'], sec['id']) + '''<main class="mid"><div class="crumb"><a href="index.html">হোম</a> › %s</div>
<div class="sechd"><img src="assets/%s.svg" alt=""><div><h1>%s</h1><p class="lead">%s</p></div></div>%s</main>''' % (
        sec['name'], sec['logo'], sec['name'], sec['desc'], guide_list(sec)) + FOOT)

# ---- guide pages
for sl, G in GUIDES.items():
    sec, grp = GSEC[sl]
    seq = order(sec); i = seq.index(sl)
    side = ''.join('<div class="grp"><h4>%s</h4>%s</div>' % (g, ''.join('<a href="%s.html"%s>%s</a>' % (x, ' class="on"' if x == sl else '', GUIDES[x]['short']) for x in ss)) for g, ss in sec['groups'])
    steps = ''; toc = ''
    if G['need']:
        steps += '<div class="need" id="need"><h3>শুরুর আগে যা লাগবে</h3><ul>%s</ul></div>' % ''.join('<li>%s</li>' % n for n in G['need'])
        toc += '<a href="#need">শুরুর আগে</a>'
    for k, (t, txt, img, notes, tip) in enumerate(G['steps'], 1):
        sid = 's%d' % k
        toc += '<a href="#%s">%s. %s</a>' % (sid, bn(k), t)
        body = '<p>%s</p>' % txt if txt else ''
        if img:
            cap = '<ol class="nums">%s</ol>' % ''.join('<li><i>%d</i><span>%s</span></li>' % (j, n) for j, n in enumerate(notes, 1)) if notes else ''
            body += '<div class="shot%s">' % (' wide' if is_wide(sec['id'], img) else '') + '<a href="img/%s/%s.webp" class="zoom"><img src="img/%s/%s.webp" alt="%s" loading="lazy"></a><div class="cap">%s</div></div>' % (sec['id'], img, sec['id'], img, html.escape(strip(t)), cap)
        elif notes:
            body += '<ul>%s</ul>' % ''.join('<li>%s</li>' % n for n in notes)
        if tip: body += '<div class="tip"><b>মনে রাখুন:</b> %s</div>' % tip
        steps += '<section class="step" id="%s"><div class="num">%s</div><div class="sb"><h2>%s</h2>%s</div></section>' % (sid, bn(k), t, body)
    prev = '<a href="%s.html"><small>← আগের</small>%s</a>' % (seq[i-1], GUIDES[seq[i-1]]['short']) if i > 0 else '<span></span>'
    nxt = '<a class="r" href="%s.html"><small>পরের →</small>%s</a>' % (seq[i+1], GUIDES[seq[i+1]]['short']) if i < len(seq)-1 else '<span></span>'
    write(sl + '.html', head(G['title'], sec['id']) + '''<div class="wrap"><aside class="side">%s</aside><article>
<div class="crumb"><a href="index.html">হোম</a> › <a href="%s.html">%s</a> › %s</div><h1>%s</h1>
<div class="meta"><span>সময়: <b>%s মিনিট</b></span><span>কার জন্য: <b>%s</b></span><span>হালনাগাদ: <b>%s</b></span></div>
<p class="lead">%s</p>%s
<p class="note">ছবির নাম আর নম্বর সব নমুনা। আপনার ফোনে আপনার GP-র তথ্য দেখাবে। ছবিতে চাপলে বড় হবে।</p>
<div class="pn">%s%s</div></article><nav class="toc"><h4>এই পাতায়</h4>%s</nav></div>''' % (
        side, sec['id'], sec['name'], grp, G['title'], bn(G['mins']), G['who'], UPDATED, G['intro'], steps, prev, nxt, toc) + FOOT)

# ---- search index
idx = [{'t': G['title'], 'u': sl + '.html', 's': GSEC[sl][0]['name'],
        'x': ' '.join(strip(st[0]) + ' ' + strip(st[1]) + ' ' + ' '.join(strip(n) for n in st[3]) for st in G['steps'])} for sl, G in GUIDES.items()]
write('search.js', 'window.HELP_IDX=' + json.dumps(idx, ensure_ascii=False) + ';\n')
print('built', len(GUIDES), 'guides')
