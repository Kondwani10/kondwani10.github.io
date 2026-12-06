// Multi-phone adapter: talks to Supabase (RPC only) and listens on a Realtime broadcast topic.
// The publishable (anon) key below is meant to be public; every write is checked inside the database.
window.PL_REMOTE = true;
(function () {
  const CFG = { url: 'https://xgvjfdbbrarvyxyeuurf.supabase.co', key: 'sb_publishable_Sf8xSLvu4pTgUIP73BWgYA_Tf9QLj79' };
  const E = () => window.PLEngine;
  const fail = (msg, status, data) => Object.assign(new Error(msg), { status, data: Object.assign({ error: msg }, data || {}) });
  let client = null;
  function sb() { if (!client && window.supabase) client = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }); return client; }

  async function rpc(fn, args) {
    let r;
    try {
      r = await fetch(CFG.url + '/rest/v1/rpc/' + fn, { method: 'POST', cache: 'no-store', headers: { apikey: CFG.key, 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
    } catch (e) { throw fail('No connection. Check your signal and try again.', 0); }
    let j = null; try { j = await r.json(); } catch (e) { }
    if (!r.ok) throw fail((j && j.message) || ('Server error ' + r.status), r.status >= 500 ? 503 : 400);
    if (j && typeof j === 'object' && !Array.isArray(j) && j.error && !j.conflict) throw fail(j.error, j.status || 400, j);
    return j;
  }
  const keyOk = new Map();
  async function checkKey(id, key) {
    const k = id + ':' + key;
    if (!keyOk.has(k)) keyOk.set(k, await rpc('pl_check_key', { p_id: id, p_key: key }));
    return keyOk.get(k);
  }
  async function getRow(id) {
    const row = await rpc('pl_get_session', { p_id: id });
    if (!row) throw fail('Session not found', 404);
    return row;
  }
  const docOf = row => Object.assign({}, row.state, { id: row.id, name: row.name, version: row.version });
  function view(row, admin) {
    const v = E().publicView(docOf(row), admin);
    v.serverTime = row.serverTime; v.updatedAt = row.updated;
    return v;
  }
  function cleanDoc(s) {
    const o = JSON.parse(JSON.stringify(s));
    delete o.adminKey; delete o.version; delete o.standings; delete o.teamStandings; delete o.serverTime; delete o.updatedAt;
    if (o.log && o.log.length > 300) o.log = o.log.slice(-300);
    return o;
  }
  function freshDoc(name, demo) { const s = cleanDoc(E().newSessionObj('x', null, name, demo)); delete s.id; return s; }

  async function api(path, opts, KEY) {
    opts = opts || {};
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (path === '/api/sessions') {
      const name = String(body.name || 'Pickleball Zero').replace(/[<>]/g, '').slice(0, 40);
      let s = freshDoc(name, !!body.demo);
      if (body.copyFrom) {
        const o = docOf(await getRow(body.copyFrom));
        s.players = o.players.filter(x => !x.removed).map(x => Object.assign({}, x, { active: false }));
        s.teams = o.teams.slice(); s.courts = o.courts.slice(); s.settings = Object.assign({}, o.settings);
      }
      if (body.importState && typeof body.importState === 'object') {
        const inc = body.importState;
        s = cleanDoc(Object.assign(s, {
          players: Array.isArray(inc.players) ? inc.players : [],
          teams: Array.isArray(inc.teams) ? inc.teams : [],
          courts: Array.isArray(inc.courts) ? inc.courts : [],
          rounds: Array.isArray(inc.rounds) ? inc.rounds : [],
          settings: inc.settings && typeof inc.settings === 'object' ? Object.assign({}, s.settings, inc.settings) : s.settings,
          nextMode: inc.nextMode || s.nextMode,
          medalFormat: inc.medalFormat != null ? inc.medalFormat : s.medalFormat,
          log: Array.isArray(inc.log) ? inc.log.slice(-300) : [],
          name: name,
          ended: !!inc.ended,
          endedAt: inc.endedAt || null
        }));
        delete s.importNotes;
        delete s.adminKey;
      }
      const j = await rpc('pl_create_session', { p_name: name, p_state: s });
      return { id: j.id, key: j.key };
    }
    const m = path.match(/^\/api\/s\/([a-f0-9]{16})(\/action)?$/);
    if (!m) throw fail('Bad session link.', 400);
    const id = m[1];
    if (!m[2]) {
      const row = await getRow(id);
      let admin = false;
      if (KEY) { admin = await checkKey(id, KEY); if (!admin) throw fail('Organizer link not valid', 403); }
      return view(row, admin);
    }
    const a = body;
    if (a.type === 'score' && Array.isArray(a.games)) {
      const r = await rpc('pl_submit_series', { p_id: id, p_match_id: a.matchId, p_games: a.games, p_by: a.by || null, p_base_at: a.baseAt == null ? null : a.baseAt });
      if (r && r.conflict) throw fail(r.error || 'Someone already entered this score.', 409, { current: r.current });
      return view(await getRow(id), false);
    }
    if (a.type === 'score') {
      const r = await rpc('pl_submit_score', { p_id: id, p_match_id: a.matchId, p_s1: a.s1 == null ? null : a.s1, p_s2: a.s2 == null ? null : a.s2,
        p_scores: a.scores || null, p_capped: !!a.capped, p_by: a.by || null, p_base_at: a.baseAt == null ? null : a.baseAt });
      if (r && r.conflict) throw fail(r.error || 'Someone already entered this score.', 409, { current: r.current });
      return view(await getRow(id), false);
    }
    if (!KEY) throw fail('Organizer link required for that.', 403);
    if (a.type === 'undo') { await rpc('pl_admin_undo', { p_id: id, p_key: KEY }); return view(await getRow(id), true); }
    if (a.type === 'deleteSession') { await rpc('pl_delete_session', { p_id: id, p_key: KEY }); return { ok: true }; }
    // Admin actions run the shared engine (incl. the scheduler) on this device, then save with an optimistic version check.
    for (let attempt = 0; attempt < 6; attempt++) {
      const row = await getRow(id);
      const s = docOf(row);
      try { E().act(s, a, true); } catch (e) { throw fail(e.message, e.code || 400, { current: e.current }); }
      const r = await rpc('pl_admin_save', { p_id: id, p_key: KEY, p_expected_version: row.version, p_state: cleanDoc(s) });
      if (r && r.conflict) { await new Promise(res => setTimeout(res, 80 + Math.random() * 200)); continue; }
      s.version = r.version;
      return Object.assign(E().publicView(s, true), { serverTime: Date.now() });
    }
    throw fail('Busy: others are saving at the same moment. Try again.', 503);
  }

  // Realtime: public broadcast topic per session ("pl:<id>"), payload is just the new version number.
  function subscribe(id, onVersion, onStatus) {
    const c = sb(); if (!c) { onStatus(false); return () => { }; }
    const ch = c.channel('pl:' + id, { config: { private: false } });
    ch.on('broadcast', { event: 'v' }, msg => { const v = msg && msg.payload && msg.payload.v; onVersion(+v); })
      .subscribe(st => onStatus(st === 'SUBSCRIBED'));
    return () => { try { c.removeChannel(ch); } catch (e) { } };
  }

  function qrSvg(text) {
    if (!window.qrcode) return '';
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: 'QR code' });
  }
  window.PLRemote = { api, subscribe, qrSvg, rpc };
})();
