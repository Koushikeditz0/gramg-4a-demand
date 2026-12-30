// Shared helpers for Report pages (report.js, report-ov.js, report-pay.js).
// Exposes window.ReportUtils so each page uses identical formatting and DOM helpers.
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function n(x) { return Number(x || 0).toLocaleString('en-IN'); }
  function rs(x, zero) {
    x = Number(x || 0);
    if (!x) return zero != null ? zero : '—';
    return x >= 1e7 ? '₹' + (x / 1e7).toFixed(2) + ' Cr'
         : x >= 1e5 ? '₹' + (x / 1e5).toFixed(2) + ' L'
         : '₹' + n(Math.round(x));
  }
  function pct(a, b) { return b ? Math.round(a * 100 / b) : 0; }
  function dmy(d) {
    if (!d) return '';
    var p = String(d).slice(0, 10).split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d;
  }
  function when(ts) {
    if (!ts) return 'Never';
    var d = new Date(ts), now = new Date(), days = Math.floor((now - d) / 864e5);
    var t = d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
    if (days < 1 && d.getDate() === now.getDate()) return 'Today ' + t;
    if (days < 2) return 'Yesterday ' + t;
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' }) + ' ' + t;
  }
  function whenShort(ts) {
    if (!ts) return 'never';
    return new Date(ts).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }
  function objs(d) {
    var f = d.fields || [];
    return (d.rows || []).map(function (r) { var o = {}; f.forEach(function (k, i) { o[k] = r[i]; }); return o; });
  }

  window.ReportUtils = { $: $, el: el, n: n, rs: rs, pct: pct, dmy: dmy, when: when, whenShort: whenShort, objs: objs };
})();
