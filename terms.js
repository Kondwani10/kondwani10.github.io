// First-use terms gate and shared Terms text. Version bumps re-prompt.
(function (root) {
  'use strict';
  const VERSION = 1;
  const DATE = '2026-12-05';
  const KEY = 'pz-terms-v1';
  const SUMMARY = ["Pickleball Zero is a free tool for organizing games, provided as is, with no promises about scores, standings, or uptime.", "Play is at your own risk. The app only organizes games; you are responsible for your own health and safety.", "Names and scores stay on this device, and in a hosted database if you use the multi-phone version. Only enter names of people who agree, and do not enter sensitive personal information. Anyone with a session link can see that session.", "By tapping I agree, you accept the Terms."];
  const FULL_HTML = "<p class=\"muted\">Effective December 5, 2026</p>\n<p>These terms are between you and <b>Pickleball Zero</b>. They apply to this website and the Pickleball Zero apps, including the one-device, offline, and multi-phone versions.</p>\n<p>Questions? Open a <a href=\"https://github.com/Pickleball-Zero/pickleball-zero.github.io/issues\">GitHub issue on the project</a>.</p>\n\n<h2>A free service, provided as is</h2>\n<p>Pickleball Zero is free. It is provided \u201cas is\u201d and \u201cas available.\u201d We make no warranties, express or implied, including about the accuracy of scores, standings, or schedules, or about uptime or that the service will be error-free or uninterrupted.</p>\n\n<h2>Limitation of liability</h2>\n<p>To the fullest extent the law allows, Pickleball Zero is not liable for indirect, incidental, special, or consequential damages, for lost data, or for disputes over results or standings, whether or not we were told that such harm might happen. Your only remedy for dissatisfaction is to stop using the service.</p>\n\n<h2>Play at your own risk</h2>\n<p>Pickleball is a physical activity. You play at your own risk. This app only organizes games. It does not supervise play or provide medical or safety advice. Players are responsible for their own health, safety, and any injuries. If you have any doubt about whether you should play, consult a doctor first.</p>\n\n<h2>Your data</h2>\n<p>Player names and scores are stored on the device you use. If you use the multi-phone version, they are also stored in a hosted database so other phones in the session can see them.</p>\n<p>Only enter names of people who agree to be included. Do not enter sensitive personal information (for example, medical details, payment data, or government ID numbers).</p>\n<p>Sessions may be deleted at any time. Anyone who has a link to a session can see that session, including names, games, and scores. Share organizer links only with people you trust.</p>\n\n<h2>Acceptable use</h2>\n<p>Do not abuse the service, try to disrupt it, break into it, or overload it. Do not impersonate another person or misrepresent who you are.</p>\n\n<h2>No affiliation</h2>\n<p>Pickleball Zero is not affiliated with DUPR, USA Pickleball, any city, parks department, or other government body, or any facility or club.</p>\n\n<h2>Changes to these terms</h2>\n<p>These terms may change. If they do, we may ask you to accept the new version before you keep using the app. Continued use after a change means you accept the updated terms.</p>\n\n<h2>Severability</h2>\n<p>If a court finds any part of these terms unenforceable, the rest still applies.</p>\n\n<p class=\"small muted\">This page is for your information and is not legal advice.</p>";

  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function isOfflinePage() {
    try { return /offline\.html$/i.test(location.pathname) || location.protocol === 'file:'; } catch (e) { return false; }
  }
  function isLiveApp() {
    try { return !!root.PL_REMOTE || /\/live\/?$/i.test(location.pathname); } catch (e) { return false; }
  }
  function termsUrl() {
    if (isOfflinePage()) return '#/terms';
    if (isLiveApp()) return '../terms.html';
    return 'terms.html';
  }
  function read() {
    try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; }
  }
  function ok() {
    const v = read();
    return !!(v && Number(v.version) === VERSION);
  }
  function accept() {
    const rec = { version: VERSION, date: DATE, acceptedAt: new Date().toISOString() };
    try { localStorage.setItem(KEY, JSON.stringify(rec)); } catch (e) { }
    return rec;
  }

  function addFooter() {
    if (document.querySelector('.site-foot')) return;
    if (!document.body) return;
    const f = document.createElement('footer');
    f.className = 'site-foot noprint';
    const href = termsUrl();
    const ext = href.indexOf('terms.html') >= 0;
    f.innerHTML = '<a href="' + esc(href) + '"' + (ext ? ' target="_blank" rel="noopener"' : '') + '>Terms</a>';
    document.body.appendChild(f);
  }

  let gateEl = null, untrap = null, pending = [];
  function focusables(el) {
    return [...el.querySelectorAll('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter(n => !n.disabled && n.getAttribute('aria-hidden') !== 'true' && n.offsetParent !== null);
  }
  function trap(el) {
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return; }
      if (e.key !== 'Tab') return;
      const list = focusables(el);
      if (!list.length) { e.preventDefault(); return; }
      const first = list[0], last = list[list.length - 1];
      if (e.shiftKey && (document.activeElement === first || !el.contains(document.activeElement))) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !el.contains(document.activeElement))) {
        e.preventDefault(); first.focus();
      }
    }
    el.addEventListener('keydown', onKey);
    const btn = el.querySelector('#terms-agree');
    setTimeout(() => { try { (btn || el).focus(); } catch (e) { } }, 0);
    return () => el.removeEventListener('keydown', onKey);
  }
  function lockBackground(on) {
    document.documentElement.classList.toggle('terms-locked', on);
    ['header.top', '#app', '#toast', '#modal', 'nav', 'footer.site-foot'].forEach(sel => {
      document.querySelectorAll(sel).forEach(n => {
        if (on) {
          n.setAttribute('aria-hidden', 'true');
          try { n.inert = true; } catch (e) { }
        } else {
          n.removeAttribute('aria-hidden');
          try { n.inert = false; } catch (e) { }
        }
      });
    });
  }
  function hideGate() {
    if (untrap) { untrap(); untrap = null; }
    if (gateEl) { gateEl.remove(); gateEl = null; }
    lockBackground(false);
  }
  function finish() {
    accept();
    hideGate();
    const cbs = pending.slice(); pending = [];
    cbs.forEach(fn => { try { fn(); } catch (e) { } });
  }
  function showGate(cb) {
    if (typeof cb === 'function') pending.push(cb);
    if (gateEl) return;
    lockBackground(true);
    const ext = termsUrl().indexOf('terms.html') >= 0;
    const link = ext
      ? '<a href="' + esc(termsUrl()) + '" target="_blank" rel="noopener" id="terms-full-link">Read the full Terms of Use</a>'
      : '<button type="button" class="linkish" id="terms-full-link">Read the full Terms of Use</button>';
    const el = document.createElement('div');
    el.id = 'terms-gate';
    el.className = 'modal terms-gate';
    el.innerHTML = '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="terms-title" tabindex="-1">' +
      '<h2 id="terms-title" style="margin-top:0">Before you start</h2>' +
      '<div class="terms-summary">' + SUMMARY.map(p => '<p>' + esc(p) + '</p>').join('') + '</div>' +
      '<p class="small">' + link + '</p>' +
      '<div id="terms-full" class="terms-full" hidden><article>' + FULL_HTML + '</article></div>' +
      '<div class="row" style="margin-top:12px"><button class="btn grow" id="terms-agree">I agree</button></div>' +
      '<p class="small muted" style="margin:10px 0 0">Effective December 5, 2026 · Pickleball Zero</p>' +
      '</div>';
    document.body.appendChild(el);
    gateEl = el;
    const sheet = el.querySelector('.sheet');
    const agree = el.querySelector('#terms-agree');
    agree.addEventListener('click', finish);
    const fl = el.querySelector('#terms-full-link');
    if (fl && fl.tagName === 'BUTTON') {
      fl.addEventListener('click', () => {
        const box = el.querySelector('#terms-full');
        const open = box.hidden;
        box.hidden = !open;
        fl.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) box.scrollIntoView({ block: 'nearest' });
      });
      fl.setAttribute('aria-expanded', 'false');
      fl.setAttribute('aria-controls', 'terms-full');
    }
    untrap = trap(sheet);
  }
  function ensure(cb) {
    if (ok()) { if (typeof cb === 'function') cb(); return; }
    const go = () => showGate(cb);
    if (document.body) go();
    else document.addEventListener('DOMContentLoaded', go);
  }
  function renderInto(el) {
    if (!el) return;
    el.innerHTML = '<article class="terms-article"><h1>Terms of Use</h1>' + FULL_HTML + '</article>';
  }

  root.PZTerms = { ok, ensure, accept, read, version: VERSION, date: DATE, termsUrl, fullHtml: () => FULL_HTML, summary: () => SUMMARY.slice(), renderInto, key: KEY };

  function start() {
    addFooter();
    if (document.body && document.body.id === 'terms-page') return;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})(typeof window !== 'undefined' ? window : globalThis);
