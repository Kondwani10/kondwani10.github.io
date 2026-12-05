// Offline (single-device) adapter: same engine as the server, stored in this browser's localStorage.
window.PL_LOCAL = true;
(function () {
  const KEY = 'pz-local-db';
  const E = () => window.PLEngine;
  const hexid = () => Array.from(crypto.getRandomValues(new Uint8Array(5))).map(b => b.toString(16).padStart(2, '0')).join('');
  function db() { try { return JSON.parse(localStorage.getItem(KEY)) || { cur: null, sessions: {} }; } catch (e) { return { cur: null, sessions: {} }; } }
  function saveDb(d) { try { localStorage.setItem(KEY, JSON.stringify(d)); } catch (e) { alert('Could not save on this device (storage full?). ' + e.message); } }
  function ensure() { const d = db(); if (!d.cur || !d.sessions[d.cur]) { const s = E().newSessionObj(hexid(), 'local', 'Pickleball Zero', false); d.sessions[s.id] = { s, undo: [] }; d.cur = s.id; saveDb(d); } return d; }
  const fail = (msg, status, current) => Object.assign(new Error(msg), { status, data: { error: msg, current } });
  async function api(path, opts = {}) {
    const d = ensure(); const body = opts.body ? JSON.parse(opts.body) : {};
    if (path === '/api/sessions') {
      const s = E().newSessionObj(hexid(), 'local', String(body.name || 'Pickleball Zero').replace(/[<>]/g, '').slice(0, 40), !!body.demo);
      const o = body.copyFrom && d.sessions[body.copyFrom] && d.sessions[body.copyFrom].s;
      if (o) { s.players = o.players.filter(x => !x.removed).map(x => ({ ...x, active: false })); s.teams = o.teams.slice(); s.courts = o.courts.slice(); s.settings = { ...o.settings }; }
      if (body.importState && typeof body.importState === 'object') {
        const inc = body.importState;
        if (Array.isArray(inc.players)) s.players = inc.players;
        if (Array.isArray(inc.teams)) s.teams = inc.teams;
        if (Array.isArray(inc.courts)) s.courts = inc.courts;
        if (Array.isArray(inc.rounds)) s.rounds = inc.rounds;
        if (inc.settings && typeof inc.settings === 'object') s.settings = Object.assign({}, s.settings, inc.settings);
        if (inc.nextMode) s.nextMode = inc.nextMode;
        if (inc.medalFormat != null) s.medalFormat = inc.medalFormat;
        if (Array.isArray(inc.log)) s.log = inc.log.slice(-300);
        if (Array.isArray(inc.importNotes)) s.importNotes = inc.importNotes;
        if (inc.name) s.name = String(inc.name).replace(/[<>]/g, '').slice(0, 40);
        if (inc.ended) s.ended = true;
        if (inc.endedAt) s.endedAt = inc.endedAt;
      }
      d.sessions[s.id] = { s, undo: [] }; d.cur = s.id; saveDb(d); return { id: s.id, key: 'local' };
    }
    const m = path.match(/^\/api\/s\/([a-f0-9]{10})(\/action)?$/);
    if (!m || !d.sessions[m[1]]) throw fail('Session not found', 404);
    const rec = d.sessions[m[1]], s = rec.s;
    if (!m[2]) return E().publicView(s, true);
    if (body.type === 'deleteSession') { delete d.sessions[m[1]]; d.cur = null; saveDb(d); return { ok: true }; }
    if (body.type === 'undo') { if (!rec.undo.length) throw fail('Nothing to undo.', 400); const prev = rec.undo.pop(); prev.version = s.version + 1; rec.s = prev; saveDb(d); return E().publicView(prev, true); }
    const snap = JSON.parse(JSON.stringify(s));
    try { E().act(s, body, true); } catch (e) { throw fail(e.message, e.code || 400, e.current); }
    rec.undo.push(snap); if (rec.undo.length > 20) rec.undo.shift();
    s.version++; s.updatedAt = Date.now(); if (s.log.length > 300) s.log = s.log.slice(-300);
    saveDb(d); return E().publicView(s, true);
  }
  function csv() { const d = ensure(); return E().csv(d.sessions[d.cur].s); }
  window.PLLocal = { api, csv, currentId: () => ensure().cur };
  document.addEventListener('DOMContentLoaded', () => {
    const b = document.querySelector('.brand'); if (b) b.setAttribute('href', '#/admin');
    const nav = document.createElement('nav'); nav.className = 'tabs noprint'; nav.style.cssText = 'max-width:1100px;margin:8px auto 0;padding:0 12px';
    nav.innerHTML = '<a class="btn sec sm" href="#/admin">Organizer</a> <a class="btn sec sm" href="#/player">Player view</a> <a class="btn sec sm" href="#/tv">TV</a> <a class="btn sec sm" href="#/print">Print</a> <span class="pill" style="align-self:center">Offline · this device only</span>';
    if (location.protocol !== 'file:') {
      const a = document.createElement('a'); a.className = 'btn sec sm'; a.href = 'live/'; a.textContent = 'Multi-phone version';
      nav.appendChild(document.createTextNode(' ')); nav.appendChild(a);
    }
    document.querySelector('main').before(nav);
  });
})();
