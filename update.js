// Update notice: checks version.json (never cached) and shows a non-blocking banner when a newer build is out.
// It never reloads the page by itself and never takes focus. Not included in offline.html.
(function () {
  'use strict';
  var tag = document.currentScript;
  var meta = document.querySelector('meta[name="pz-build"]');
  var loaded = meta ? meta.getAttribute('content') : '';
  var url = (tag && tag.getAttribute('data-version')) || 'version.json';
  var EVERY = 4 * 60 * 1000, MIN_GAP = 30 * 1000;
  var last = 0, newer = false, notice = null, bar = null, timer = null;
  var DKEY = 'pz-notice-dismissed';
  function dismissed() { try { return localStorage.getItem(DKEY); } catch (e) { return null; } }
  function remember(m) { try { localStorage.setItem(DKEY, m); } catch (e) { } }
  function busy() {
    var m = document.getElementById('modal');
    var a = document.activeElement;
    return (m && !m.hidden) || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }
  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'updatebar'; bar.className = 'updatebar noprint';
    bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite');
    document.body.appendChild(bar);
    return bar;
  }
  function render() {
    var parts = '';
    if (newer) parts += '<button type="button" class="upd-refresh" id="updrefresh">A new version is available. Tap to refresh when you\u2019re between games.</button>';
    if (notice && dismissed() !== notice) parts += '<div class="upd-msg"><span></span><button type="button" class="upd-x" id="updx" aria-label="Dismiss notice">\u2715</button></div>';
    if (!parts) { if (bar) { bar.remove(); bar = null; } return; }
    var b = ensureBar(); b.innerHTML = parts;
    var span = b.querySelector('.upd-msg span'); if (span) span.textContent = notice;
    var r = document.getElementById('updrefresh'); if (r) r.onclick = reload;
    var x = document.getElementById('updx'); if (x) x.onclick = function () { remember(notice); render(); };
  }
  function reload() {
    // a changed query string forces a fresh index page; the hash (route / organizer key) is kept
    var u = new URL(location.href); u.searchParams.set('r', String(Date.now())); location.replace(u.toString());
  }
  var pending = false;
  function apply() { if (busy()) { pending = true; return; } pending = false; render(); }
  function check(force) {
    if (!loaded) return;
    var now = Date.now(); if (!force && now - last < MIN_GAP) return; last = now;
    fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + now, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || typeof j !== 'object') return;
        newer = !!j.version && String(j.version) !== loaded;
        notice = j.message ? String(j.message).slice(0, 300) : null;
        apply();
      }).catch(function () { });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(false); });
  window.addEventListener('focus', function () { check(false); });
  setInterval(function () { if (pending && !busy()) apply(); }, 3000);
  timer = setInterval(function () { if (document.visibilityState === 'visible') check(true); }, EVERY);
  setTimeout(function () { check(true); }, 4000);
  window.PLUpdate = { check: function () { check(true); }, loaded: loaded };
})();
