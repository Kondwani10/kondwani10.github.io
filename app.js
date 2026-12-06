'use strict';
(() => {
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const LS = { get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } } };
const app = $('#app');
const LOCAL = !!window.PL_LOCAL;
const REMOTE = !!window.PL_REMOTE;
const HOME = REMOTE ? '#/' : '/';
const sl = (id, view, key) => (REMOTE ? '#/s/' : '/s/') + id + (view ? '/' + view : '') + (key ? '?key=' + encodeURIComponent(key) : '');
const abs = u => REMOTE ? location.origin + location.pathname + u : location.origin + u;
const go = u => { if (REMOTE) { location.hash = u.slice(1); } else location.href = u; };
const vlink = (view) => LOCAL ? '#/' + (view || 'player') : sl(S.id, view);

let S = null, route = null, KEY = null, tab = LS.get('pz-tab', 'board'), es = null, pollT = null, sseOK = false;

// theme
function applyTheme() { const t = LS.get('pz-theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); document.documentElement.dataset.theme = t; }
applyTheme(); $('#theme').onclick = () => { LS.set('pz-theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); applyTheme(); };

function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), ms); }

function parseRoute() {
  if (LOCAL) { const v = (location.hash.replace(/^#\/?/, '') || 'admin'); return { view: ['admin', 'tv', 'player', 'print', 'terms'].includes(v) ? v : 'admin', id: window.PLLocal.currentId(), key: 'local' }; }
  let pathPart = location.pathname, qs = location.search;
  if (REMOTE) { const h = location.hash.replace(/^#/, ''); const i = h.indexOf('?'); pathPart = i >= 0 ? h.slice(0, i) : h; qs = i >= 0 ? h.slice(i) : ''; }
  const m = pathPart.match(/^\/s\/([a-f0-9]{10,16})(?:\/(admin|tv|print))?\/?$/);
  if (!m) return { view: 'home' };
  const id = m[1]; const q = new URLSearchParams(qs);
  let view = m[2] || 'player';
  if (q.get('key')) { LS.set('pz-key-' + id, q.get('key')); }
  return { view, id, key: view === 'admin' || view === 'print' ? (q.get('key') || LS.get('pz-key-' + id, null)) : null };
}

async function api(path, opts = {}) {
  if (LOCAL) return window.PLLocal.api(path, opts);
  if (REMOTE) return window.PLRemote.api(path, opts, KEY);
  const h = { 'Content-Type': 'application/json' }; if (KEY) h['X-Admin-Key'] = KEY;
  const r = await fetch(path, { ...opts, headers: h, cache: 'no-store' });
  let j = null; try { j = await r.json(); } catch (e) { }
  if (!r.ok || (j && j.error)) { const e = new Error((j && j.error) || ('HTTP ' + r.status)); e.status = (j && j.status) || r.status; e.data = j; throw e; }
  return j;
}
async function load() {
  try { const j = await api('/api/s/' + route.id); setState(j); $('#live').className = 'live ' + (sseOK ? 'on' : ''); return 'ok'; }
  catch (e) {
    if (e.status === 404) {
      const listed = LS.get('pz-mine', []).some(x => x.id === route.id);
      app.innerHTML = `<div class="card"><h1>Session not found</h1><p>This session may have been deleted.</p><div class="row" style="margin-top:12px">${listed ? `<button type="button" class="btn sec" id="deadrm">Remove from this device</button>` : ''}<a class="btn" href="${HOME}">Go home</a></div></div>`;
      if (listed) $('#deadrm').onclick = () => { if (confirm('Remove this session from this device’s list? This only hides it here.')) { forgetSession(route.id); go(HOME); } };
      stopLive(); return 'gone';
    }
    if (e.status === 403) {
      app.innerHTML = `<div class="card"><h1>Organizer link not valid</h1><p>The key in this link is wrong. <a href="${sl(route.id)}">Open the player view</a></p></div>`;
      stopLive(); return 'forbidden';
    }
    const msg = (e && e.message) || 'No connection. Check your signal and try again.';
    if (S && S.id === route.id) { $('#live').className = 'live off'; return 'error'; }
    app.innerHTML = `<div class="card"><h1>Couldn’t load this session</h1><p>${esc(msg)}</p><div class="row" style="margin-top:12px"><button type="button" class="btn" id="loadretry">Try again</button><a class="btn sec" href="${HOME}">Go home</a></div></div>`;
    $('#loadretry').onclick = () => { load().then(st => { if (st === 'ok' && route.view !== 'print') startLive(); }); };
    $('#live').className = 'live off'; return 'error';
  }
}
let lastLoad = 0, autoBusy = false;
function setState(j) {
  lastLoad = Date.now();
  if (S && S.id === j.id && j.version < S.version) return;
  S = j; document.title = S.name + ' · Pickleball Zero'; $('#sessname').textContent = S.name + (S.demo ? ' (demo)' : '');
  render();
  if (REMOTE) maybeAutoAdvance();
}
// Players' scores are saved by the database; the organizer's open device starts the next round when auto-advance is on.
function maybeAutoAdvance() {
  if (!route || route.view !== 'admin' || !S || S.ended || !S.settings.autoAdvance || autoBusy) return;
  const c = cur(); if (!c || !c.matches.length || !c.matches.every(m => m.status === 'final')) return;
  autoBusy = true; act({ type: 'advance' }, true).then(() => toast('All courts reported — next round started')).catch(() => { }).finally(() => { autoBusy = false; });
}
let unsub = null;
function startLive() {
  stopLive();
  if (LOCAL) { window.addEventListener('storage', () => load()); return; }
  if (REMOTE) {
    const id = route.id;
    unsub = window.PLRemote.subscribe(id, v => { if (!route || route.id !== id) return; if (!S || v !== S.version) load(); }, ok => { sseOK = ok; $('#live').className = 'live ' + (ok ? 'on' : 'off'); });
    // 5-second polling fallback (slower when Realtime is connected)
    pollT = setInterval(() => { if (document.visibilityState !== 'visible') return; if (!sseOK || Date.now() - lastLoad > 20000) load(); }, 5000);
    return;
  }
  try {
    es = new EventSource('/api/s/' + route.id + '/events');
    es.addEventListener('v', ev => { sseOK = true; $('#live').className = 'live on'; if (!S || +ev.data !== S.version) load(); });
    es.onerror = () => { sseOK = false; $('#live').className = 'live off'; };
  } catch (e) { }
  pollT = setInterval(() => { if (!sseOK || document.visibilityState === 'visible') load(); }, sseOK ? 8000 : 4000);
}
function stopLive() { if (es) es.close(); es = null; clearInterval(pollT); if (unsub) { unsub(); unsub = null; } sseOK = false; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && route && route.id) load(); });
setInterval(tickTimers, 1000);

async function act(a, quiet) {
  try { const j = await api('/api/s/' + route.id + '/action', { method: 'POST', body: JSON.stringify(a) }); setState(j); if (!quiet) toast('Saved'); return j; }
  catch (e) { if (e.status === 409) throw e; toast(e.message, 4500); throw e; }
}

// ---------- helpers
const P = id => (S.players.find(p => p.id === id) || { name: '?' });
const nm = id => esc(P(id).name);
const cur = () => S.rounds.find(r => r.status === 'playing');
const upc = () => S.rounds.find(r => r.status === 'upcoming');
const lastMedal = () => [...S.rounds].reverse().find(r => r.type === 'medal');
const me = () => LS.get('pz-me-' + route.id, '');
const FMT_LABEL = { rotate: 'Rotate', ladder: 'Up & down ladder', swiss: 'Match by record' };
const FMT_HELP = { rotate: 'Rotate = fair sit-outs, mixed partners, fewest repeats.', ladder: 'Up & down ladder = winners move up a court, losers move down, partners split each round. Top-court winners and bottom-court losers stay. Set the top court on the Courts tab.', swiss: 'Match by record = after each round, players with similar records (by your Rank by setting) share a court. Nobody is eliminated; repeat partners and opponents are avoided. The best records play on the top court.' };
const fmtNow = () => (S.settings && S.settings.format) || 'rotate';
const roundLabel = r => r.type === 'medal' ? 'Medal round' : r.type === 'bonus' ? `Round ${r.n} · Bonus (by standings)` : `Round ${r.n}${r.format && r.format !== 'rotate' ? ' · ' + FMT_LABEL[r.format] : ''}`;
// a ladder / by-record "up next" round is only shown once it was built from this round's final scores
const nextPending = u => { if (!u || !u.provisional || !window.PLEngine) return false; const c = cur(); return !!c && (!window.PLEngine.roundComplete(c) || u.basis !== window.PLEngine.roundSig(c)); };
const NEXT_PENDING = 'Courts for the next round are set from this round’s results. They appear here once every score is in.';
function fmtSeg(u) {
  const med = u && u.type === 'medal', f = fmtNow();
  return `<div class="seg fmtseg" role="group" aria-label="Next round type">${['rotate', 'ladder', 'swiss'].map(k => `<button data-fmt="${k}" aria-pressed="${S.nextMode === 'regular' && f === k && !med}">${k === 'rotate' ? 'Rotate' : k === 'ladder' ? 'Ladder' : 'By record'}</button>`).join('')}<button data-mode="bonus" aria-pressed="${S.nextMode === 'bonus' && !med}">Bonus</button></div>`;
}
function matchOf(r, id) { return r && r.matches.find(m => [...m.t1, ...m.t2].includes(id)); }
function sideText(ids) { return ids.map(nm).join(' &amp; '); }

function courtCard(r, m, opts = {}) {
  const fin = m.status === 'final', ct = m.kind === 'cutthroat';
  const mine = opts.me && [...m.t1, ...m.t2].includes(opts.me);
  const w1 = fin && m.s1 > m.s2, w2 = fin && m.s2 > m.s1;
  const medal = m.medal ? `<span class="pill ${m.medal}">${m.medal === 'gold' ? '🥇 Gold match' : '🥉 Bronze match'}</span>` : '';
  const kind = (m.kind === 'singles' ? '<span class="pill">Singles</span>' : ct ? '<span class="pill">Cut-throat (3 players)</span>' : '') + (r && (r.format === 'ladder' || r.format === 'swiss') && m.kind === 'doubles' && r.matches.find(x => x.kind === 'doubles') === m ? '<span class="pill gold">▲ Top court</span>' : '');
  let body;
  if (ct) body = `<div class="team t1"><span class="nm">${m.t1.map((id, i) => nm(id) + (fin && m.scores ? ` <b>${m.scores[i]}</b>` : '')).join(' · ')}</span></div><div class="small muted">Each player keeps their own score. Counts as games played only.</div>`;
  else body = `<div class="team t1 ${w1 ? 'win' : ''}"><span class="nm">${sideText(m.t1)}</span><span class="sc">${fin ? m.s1 : ''}</span></div><div class="vs">vs</div><div class="team t2 ${w2 ? 'win' : ''}"><span class="nm">${sideText(m.t2)}</span><span class="sc">${fin ? m.s2 : ''}</span></div>`;
  const bo = ct ? 1 : (m.bestOf || 1), gs = Array.isArray(m.games) ? m.games : [];
  const sw1 = gs.filter(g => g[0] > g[1]).length, sw2 = gs.length - sw1;
  const boPill = bo > 1 ? `<span class="pill">Best of ${bo}</span>` : '';
  const gamesLine = bo > 1 && gs.length ? `<div class="small muted games">Games: ${gs.map(g => g[0] + '–' + g[1]).join(', ')}${fin ? '' : ` · series ${sw1}–${sw2} so far`}</div>` : '';
  const lenPick = opts.pickLen && !ct && !fin && !gs.length && r.status !== 'done' ? `<label class="small lenpick">Match length <select data-mbo="${m.id}" aria-label="Match length for court ${esc(m.court)}">${[[1, 'Single game'], [3, 'Best of 3'], [5, 'Best of 5']].map(([k, l]) => `<option value="${k}" ${bo === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : '';
  let foot = gamesLine + lenPick;
  if (opts.scorable) {
    if (m.status === 'skipped') foot += `<span class="pill warn">Skipped</span>`;
    foot += `<div class="row" style="margin-top:8px"><button class="btn ${fin ? 'sec sm' : ''}" data-score="${m.id}">${fin ? 'Fix score' : (bo > 1 && gs.length ? 'Enter next game' : 'Enter score')}</button>${opts.admin && fin ? `<button class="btn bad sm" data-clear="${m.id}">Clear</button>` : ''}</div>`;
    if (fin) foot += `<div class="small muted">Entered by ${esc(m.by || '?')}${m.capped ? ' · time cap' : ''}</div>`;
  } else if (m.status === 'skipped') foot = `<span class="pill warn">Skipped</span>`;
  return `<div class="court ${fin ? 'done' : ''} ${mine ? 'mine' : ''}"><div class="cn"><span>Court <b>${esc(m.court)}</b></span><span>${medal}${kind}${boPill}${fin ? ' <span class="pill ok">Final</span>' : ''}</span></div>${body}${foot}</div>`;
}
function sittingBox(r, label = 'Sitting out / sub') {
  if (!r.sitting || !r.sitting.length) return '';
  return `<div class="sitting">🪑 ${label}: ${r.sitting.map(nm).join(', ')}</div>`;
}
function timerHTML(r) {
  if (!r || !r.startedAt) return '';
  return `<span class="timer" data-start="${r.startedAt}" data-cap="${S.settings.timeCapMin || 0}"></span>`;
}
function tickTimers() {
  const skew = S && S.serverTime ? 0 : 0;
  document.querySelectorAll('.timer[data-start]').forEach(el => {
    const el_ms = Date.now() - +el.dataset.start + skew, cap = +el.dataset.cap * 60000;
    const f = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
    if (cap) { const left = cap - el_ms; el.textContent = left >= 0 ? '⏱ ' + f(left) + ' left' : '⏱ Time! +' + f(-left); el.classList.toggle('over', left < 0); }
    else el.textContent = '⏱ ' + f(el_ms);
  });
}
const RANK_LABEL = { wins: 'Ranked by win %, then wins, point differential (PD), points for.', points: 'Ranked by total points scored (PF), then point differential (PD), win %, wins.', diff: 'Ranked by point differential (PD), then points for (PF), win %, wins.' };
const rankBy = () => (S.settings && S.settings.rankBy) || 'wins';
function standingsTable(limit) {
  const rows = S.standings.filter(s => s.gp > 0 || s.active);
  if (!rows.length) return '<p class="muted">No games yet.</p>';
  const list = limit ? rows.slice(0, limit) : rows;
  return `<div class="tablewrap"><table><thead><tr><th>#</th><th>Player</th><th>W</th><th>L</th>${limit && rankBy() === 'points' ? '<th class="rk">PF</th>' : ''}<th${rankBy() === 'diff' ? ' class="rk"' : ''}>PD</th>${limit ? '' : `<th${rankBy() === 'points' ? ' class="rk"' : ''}>PF</th><th>PA</th><th>GP</th><th>Sat</th>`}</tr></thead><tbody>${list.map((s, i) => `<tr><td>${i + 1}</td><td>${esc(s.name)}${s.active ? '' : ' <span class="small muted">(out)</span>'}</td><td>${s.w}</td><td>${s.l}</td>${limit && rankBy() === 'points' ? `<td class="rk">${s.pf}</td>` : ''}<td${rankBy() === 'diff' ? ' class="rk"' : ''}>${s.pd > 0 ? '+' : ''}${s.pd}</td>${limit ? '' : `<td${rankBy() === 'points' ? ' class="rk"' : ''}>${s.pf}</td><td>${s.pa}</td><td>${s.gp}</td><td>${s.sits}</td>`}</tr>`).join('')}</tbody></table></div>${S.teamStandings.length && !limit ? `<h3>Fixed teams</h3><div class="tablewrap"><table><thead><tr><th>#</th><th>Team</th><th>W</th><th>L</th><th>PD</th></tr></thead><tbody>${S.teamStandings.map((t, i) => `<tr><td>${i + 1}</td><td>${esc(t.name)}</td><td>${t.w}</td><td>${t.l}</td><td>${t.pd}</td></tr>`).join('')}</tbody></table></div>` : ''}<p class="small muted" id="rankedby">${RANK_LABEL[rankBy()]} Fixed-team partners share their team's results.${S.settings.medalCounts ? '' : ' Medal games are not counted.'}</p>`;
}
function podiumHTML() {
  const r = lastMedal(); if (!r || r.status === 'upcoming') return '';
  const g = r.matches.find(m => m.medal === 'gold'), b = r.matches.find(m => m.medal === 'bronze');
  if (!g || g.status !== 'final') return '';
  const W = m => m.s1 > m.s2 ? m.t1 : m.t2, L = m => m.s1 > m.s2 ? m.t2 : m.t1;
  return `<div class="card"><h2>🏆 Podium</h2><div class="podium"><div class="s">🥈<br>${sideText(L(g))}</div><div class="g">🥇<br>${sideText(W(g))}</div>${b && b.status === 'final' ? `<div class="b">🥉<br>${sideText(W(b))}</div>` : '<div class="b">🥉<br><span class="small">bronze pending</span></div>'}</div></div>`;
}
function playerLink() { return LOCAL ? location.href.split('#')[0] + '#/player' : abs(sl(S.id)); }
function qrImg(u, size = 200) { if (LOCAL) return ''; if (REMOTE) return `<div class="qr" style="width:${size}px;height:${size}px" role="img" aria-label="QR code for ${esc(u)}">${window.PLRemote.qrSvg(u)}</div>`; return `<div class="qr"><img src="/qr.svg?t=${encodeURIComponent(u)}" alt="QR code for ${esc(u)}" style="width:${size}px;height:${size}px"></div>`; }

// keep typed values across re-renders
function snapshotInputs() { const o = {}; app.querySelectorAll('[data-keep]').forEach(el => o[el.dataset.keep] = { v: el.value, f: document.activeElement === el, s: el.selectionStart }); return o; }
function restoreInputs(o) { for (const k in o) { const el = app.querySelector(`[data-keep="${k}"]`); if (!el) continue; el.value = o[k].v; if (o[k].f) { el.focus(); try { el.setSelectionRange(o[k].s, o[k].s); } catch (e) { } } } }

function render() {
  if (!S) return;
  if (app.contains(document.activeElement) && document.activeElement.matches('input:not([data-keep]),select') && route.view === 'admin' && tab === 'players') { pendingRender = true; return; }
  const snap = snapshotInputs();
  if (route.view === 'tv') renderTV(); else if (route.view === 'print') renderPrint(); else if (route.view === 'admin') renderAdmin(); else renderPlayer();
  restoreInputs(snap); tickTimers();
}
let pendingRender = false;
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender) { pendingRender = false; render(); } }, 50));

// ---------- PLAYER VIEW
function renderPlayer() {
  if (S.ended) {
    const myId = me();
    const ps = S.players.filter(p => !p.removed).sort((a, b) => a.name.localeCompare(b.name));
    app.innerHTML = `
    <div class="card row"><label for="mesel" class="grow"><b>I am</b></label><select id="mesel" class="grow"><option value="">— pick your name —</option>${ps.map(p => `<option value="${p.id}" ${p.id === myId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
    ${endedBanner()}
    ${podiumHTML()}
    <h2>Final standings</h2><div class="card">${standingsTable()}</div>
    <div class="card noprint"><h3>Share this page</h3><div class="row"><button class="btn sec" id="sharebtn">Share link</button><a class="btn sec" href="${vlink('tv')}">TV mode</a></div></div>`;
    $('#mesel').onchange = e => { LS.set('pz-me-' + route.id, e.target.value); render(); };
    const sb = $('#sharebtn'); if (sb) sb.onclick = sharePlayer;
    return;
  }
  const c = cur(), u = upc(), myId = me();
  const ps = S.players.filter(p => !p.removed).sort((a, b) => a.name.localeCompare(b.name));
  let mine = '';
  if (myId && P(myId).name !== '?') {
    const mc = matchOf(c, myId), mu = matchOf(u, myId);
    const desc = (r, m) => { if (!r) return '<span>Not scheduled yet</span>'; if (r === u && nextPending(u)) return '<span>Set from this round’s results</span>'; if (!m) return r.sitting.includes(myId) ? '<span class="big">🪑 Sitting out (sub)</span>' : '<span>Not in this round (checked out?)</span>';
      const mySide = m.t1.includes(myId) ? m.t1 : m.t2, opp = m.t1.includes(myId) ? m.t2 : m.t1;
      if (m.kind === 'cutthroat') return `<span class="big">Court ${esc(m.court)}</span><br>Cut-throat with ${m.t1.filter(x => x !== myId).map(nm).join(' &amp; ')}`;
      return `<span class="big">Court ${esc(m.court)}</span><br>${mySide.length > 1 ? 'Partner: <b>' + mySide.filter(x => x !== myId).map(nm).join('') + '</b><br>' : ''}vs <b>${sideText(opp)}</b>${m.status === 'final' ? `<br>Final: ${m.t1.includes(myId) ? m.s1 + '–' + m.s2 : m.s2 + '–' + m.s1}` : ''}`; };
    mine = `<div class="mycard"><div class="row"><div class="grow"><div class="small">NOW ${c ? '· ' + esc(roundLabel(c)) : ''}</div>${desc(c, mc)}</div>${mc && mc.status !== 'final' && S.settings.allowPlayerScores ? `<button class="btn" data-score="${mc.id}">Enter score</button>` : ''}</div><hr style="border-color:rgba(255,255,255,.4)"><div class="small">UP NEXT</div>${desc(u, mu)}</div>`;
    if (!P(myId).active) mine += `<div class="warnbox">You're checked out. Ask the organizer to check you in.</div>`;
  }
  app.innerHTML = `
  <div class="card row"><label for="mesel" class="grow"><b>I am</b></label><select id="mesel" class="grow"><option value="">— pick your name —</option>${ps.map(p => `<option value="${p.id}" ${p.id === myId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
  ${mine}
  ${podiumHTML()}
  ${c ? `<h2>Now playing · ${esc(roundLabel(c))} ${timerHTML(c)}</h2><div class="courts">${c.matches.map(m => courtCard(c, m, { me: myId, scorable: S.settings.allowPlayerScores })).join('')}</div>${sittingBox(c)}` : `<div class="card"><h2>Waiting to start</h2><p class="muted">The organizer hasn't started round 1 yet. This page updates by itself.</p></div>`}
  ${u ? (nextPending(u) ? `<h2>Up next · ${esc(roundLabel(u))}</h2><p class="muted">${NEXT_PENDING}</p>` : `<h2>Up next · ${esc(roundLabel(u))}</h2><div class="courts next-mini">${u.matches.map(m => courtCard(u, m, { me: myId })).join('')}</div>${sittingBox(u, 'Sitting next')}<p class="small muted">Up next can still change if people check in or out.</p>`) : ''}
  <h2>Standings</h2><div class="card">${standingsTable()}</div>
  <div class="card noprint"><h3>Share this page</h3><div class="row"><button class="btn sec" id="sharebtn">Share link</button><a class="btn sec" href="${vlink('tv')}">TV mode</a></div><div style="margin-top:10px">${qrImg(playerLink(), 170)}</div></div>`;
  $('#mesel').onchange = e => { LS.set('pz-me-' + route.id, e.target.value); render(); };
  $('#sharebtn').onclick = sharePlayer;
}
async function sharePlayer() { const u = playerLink(); if (navigator.share) { try { await navigator.share({ title: S.name, text: 'Pickleball Zero: courts, scores and standings', url: u }); return; } catch (e) { } } copy(u); }
function copy(t) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('Link copied')).catch(() => { prompt('Copy this link:', t); }); }

// ---------- SCORE MODAL
function openScore(mid) {
  if (S && S.ended) { toast('This session has ended. Reopen it to change scores.'); return; }
  let r, m; for (const rr of S.rounds) for (const mm of rr.matches) if (mm.id === mid) { r = rr; m = mm; }
  if (!m) return;
  if (m.kind !== 'cutthroat' && (m.bestOf || 1) > 1) return openSeries(mid);
  const admin = route.view === 'admin';
  const ct = m.kind === 'cutthroat';
  const modal = $('#modal'); modal.hidden = false;
  const side = (lbl, val, id) => `<div class="side"><div class="nm">${lbl}</div><div class="score-chips" role="group" aria-label="Set score for ${esc(lbl.replace(/<[^>]+>/g, ''))}"><button type="button" class="chip-set" data-set="${id}" data-v="11" aria-label="Set score to 11">+11</button><button type="button" class="chip-set" data-set="${id}" data-v="6" aria-label="Set score to 6">+6</button></div><div class="stepper"><button type="button" data-step="${id}" data-d="-1" aria-label="minus 1">−1</button><input id="${id}" type="number" inputmode="numeric" min="0" max="99" value="${val}" aria-label="score for ${esc(lbl.replace(/<[^>]+>/g, ''))}"><button type="button" data-step="${id}" data-d="1" aria-label="plus 1">+1</button></div></div>`;
  const sides = ct ? m.t1.map((id, i) => side(nm(id), m.scores ? m.scores[i] : 0, 'sc' + i)).join('') : side(sideText(m.t1), m.s1 ?? 0, 'sc0') + side(sideText(m.t2), m.s2 ?? 0, 'sc1');
  modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="Enter score"><h2 style="margin-top:0">Court ${esc(m.court)} score</h2><p class="small muted">Game to ${S.settings.gameTo}, win by ${S.settings.winBy}.</p><div class="scorer">${sides}</div>
  ${ct ? '' : `<label class="chk"><input type="checkbox" id="capped" ${m.capped ? 'checked' : ''}> Time cap (game ended early on time)</label>`}
  ${admin ? `<label class="chk"><input type="checkbox" id="force"> Organizer override (skip score rules)</label>` : ''}
  <div id="scerr" class="warnbox" hidden></div>
  <div class="row" style="margin-top:12px"><button class="btn grow" id="scsave">Save score</button><button class="btn sec" id="sccancel">Cancel</button></div></div>`;
  const close = () => { modal.hidden = true; modal.innerHTML = ''; };
  $('#sccancel').onclick = close; modal.onclick = e => { if (e.target === modal) close(); };
  const markChips = () => {
    modal.querySelectorAll('[data-set]').forEach(b => {
      const i = $('#' + b.dataset.set);
      b.setAttribute('aria-pressed', i && String(+i.value) === b.dataset.v ? 'true' : 'false');
    });
  };
  modal.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { const i = $('#' + b.dataset.step); i.value = Math.max(0, Math.min(99, (+i.value || 0) + +b.dataset.d)); markChips(); });
  modal.querySelectorAll('[data-set]').forEach(b => b.onclick = () => { const i = $('#' + b.dataset.set); if (i) { i.value = b.dataset.v; markChips(); } });
  modal.querySelectorAll('input[type=number]').forEach(i => { i.onfocus = () => i.select(); i.oninput = markChips; });
  markChips();
  let baseAt = m.at;
  const save = async (over) => {
    const a = { type: admin ? 'setScoreAdmin' : 'score', matchId: m.id, by: admin ? 'Organizer' : (me() ? P(me()).name : 'Player'), baseAt: over ? over : baseAt };
    if (ct) a.scores = [0, 1, 2].map(i => +$('#sc' + i).value); else { a.s1 = +$('#sc0').value; a.s2 = +$('#sc1').value; a.capped = $('#capped').checked; if (admin) a.force = $('#force').checked; }
    const btn = $('#scsave'); btn.disabled = true;
    try { await act(a, true); toast('Score saved ✓'); close(); }
    catch (e) {
      btn.disabled = false;
      const box = $('#scerr'); box.hidden = false;
      if (e.status === 409 && e.data && e.data.current) { const c = e.data.current; box.innerHTML = `${esc(e.message)} <div class="row" style="margin-top:8px"><button class="btn warn sm" id="screp">Replace with mine</button><button class="btn sec sm" id="sckeep">Keep theirs</button></div>`; $('#screp').onclick = () => save(c.at); $('#sckeep').onclick = close; }
      else { box.textContent = e.message; if (/time cap/i.test(e.message) && $('#capped')) box.innerHTML += ' <button class="btn sm sec" id="capnow">It was a time cap</button>', $('#capnow').onclick = () => { $('#capped').checked = true; save(); }; }
    }
  };
  $('#scsave').onclick = () => save();
}
// ---------- SERIES SCORE MODAL (best of 3 / 5): one game at a time, same +11 / +6 chips
function scoreSideHTML(lbl, val, id) {
  const plain = esc(String(lbl).replace(/<[^>]+>/g, ''));
  return `<div class="side"><div class="nm">${lbl}</div><div class="score-chips" role="group" aria-label="Set score for ${plain}"><button type="button" class="chip-set" data-set="${id}" data-v="11" aria-label="Set score to 11">+11</button><button type="button" class="chip-set" data-set="${id}" data-v="6" aria-label="Set score to 6">+6</button></div><div class="stepper"><button type="button" data-step="${id}" data-d="-1" aria-label="minus 1">−1</button><input id="${id}" type="number" inputmode="numeric" min="0" max="99" value="${val}" aria-label="score for ${plain}"><button type="button" data-step="${id}" data-d="1" aria-label="plus 1">+1</button></div></div>`;
}
function openSeries(mid) {
  const find = () => { for (const rr of S.rounds) for (const mm of rr.matches) if (mm.id === mid) return { r: rr, m: mm }; return {}; };
  const admin = route.view === 'admin';
  const modal = $('#modal'); modal.hidden = false;
  const close = () => { modal.hidden = true; modal.innerHTML = ''; };
  const draw = () => {
    const { m } = find(); if (!m) { close(); return; }
    const bo = m.bestOf || 3, need = Math.ceil(bo / 2), gs = Array.isArray(m.games) ? m.games : [];
    const w1 = gs.filter(g => g[0] > g[1]).length, w2 = gs.length - w1, decided = w1 >= need || w2 >= need;
    const t1 = sideText(m.t1), t2 = sideText(m.t2);
    const lastCap = gs.length && gs[gs.length - 1][2];
    modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="Enter series score"><h2 style="margin-top:0">Court ${esc(m.court)} · Best of ${bo}</h2><p class="small muted">First to ${need} games wins. Each game to ${S.settings.gameTo}, win by ${S.settings.winBy}.</p>
    <div class="seriesbox" aria-live="polite"><div class="small"><b>${t1}</b> ${w1}–${w2} <b>${t2}</b></div>${gs.length ? `<ol class="gamelist">${gs.map((g, i) => `<li>Game ${i + 1}: <b>${g[0]}–${g[1]}</b>${g[2] ? ' <span class="small muted">(time cap)</span>' : ''}</li>`).join('')}</ol>` : '<p class="small muted">No games yet.</p>'}${decided ? `<p><span class="pill ok">Series decided</span> ${w1 > w2 ? t1 : t2} won ${Math.max(w1, w2)}–${Math.min(w1, w2)}.</p>` : ''}</div>
    ${decided ? '' : `<h3 style="margin:10px 0 0">Game ${gs.length + 1}</h3><div class="scorer">${scoreSideHTML(t1, 0, 'sc0')}${scoreSideHTML(t2, 0, 'sc1')}</div><label class="chk"><input type="checkbox" id="capped"> Time cap (this game ended early on time)</label>${admin ? '<label class="chk"><input type="checkbox" id="force"> Organizer override (skip score rules)</label>' : ''}`}
    <div id="scerr" class="warnbox" hidden></div>
    <div class="row" style="margin-top:12px">${decided ? '' : `<button class="btn grow" id="scsave">Save game ${gs.length + 1}</button>`}${gs.length ? '<button class="btn sec" id="scundo">Remove last game</button>' : ''}<button class="btn sec" id="sccancel">${decided ? 'Done' : 'Close'}</button></div></div>`;
    $('#sccancel').onclick = close; modal.onclick = e => { if (e.target === modal) close(); };
    const markChips = () => modal.querySelectorAll('[data-set]').forEach(b => { const i = $('#' + b.dataset.set); b.setAttribute('aria-pressed', i && String(+i.value) === b.dataset.v ? 'true' : 'false'); });
    modal.querySelectorAll('[data-step]').forEach(b => b.onclick = () => { const i = $('#' + b.dataset.step); i.value = Math.max(0, Math.min(99, (+i.value || 0) + +b.dataset.d)); markChips(); });
    modal.querySelectorAll('[data-set]').forEach(b => b.onclick = () => { const i = $('#' + b.dataset.set); if (i) { i.value = b.dataset.v; markChips(); } });
    modal.querySelectorAll('input[type=number]').forEach(i => { i.onfocus = () => i.select(); i.oninput = markChips; });
    markChips();
    const send = async (games, baseAt) => {
      const { m: cur0 } = find();
      const a = { type: admin ? 'setScoreAdmin' : 'score', matchId: mid, by: admin ? 'Organizer' : (me() ? P(me()).name : 'Player'), baseAt: baseAt != null ? baseAt : (cur0 ? cur0.at : null), games };
      if (admin && $('#force')) a.force = $('#force').checked;
      return act(a, true);
    };
    const fail = (e, games) => {
      const box = $('#scerr'); box.hidden = false;
      if (e.status === 409 && e.data && e.data.current) { const c = e.data.current; box.innerHTML = `${esc(e.message)} <div class="row" style="margin-top:8px"><button class="btn warn sm" id="screp">Replace with mine</button><button class="btn sec sm" id="sckeep">Keep theirs</button></div>`; $('#screp').onclick = () => go2(games, c.at); $('#sckeep').onclick = close; }
      else { box.textContent = e.message; if (/time cap/i.test(e.message) && $('#capped')) { box.innerHTML += ' <button class="btn sm sec" id="capnow">It was a time cap</button>'; $('#capnow').onclick = () => { $('#capped').checked = true; $('#scsave').click(); }; } }
    };
    const go2 = async (games, baseAt) => {
      try { await send(games, baseAt); const { m: n } = find(); if (n && n.status === 'final') { toast('Series decided ✓'); draw(); } else { toast('Game saved ✓'); draw(); } }
      catch (e) { fail(e, games); const sv = $('#scsave'); if (sv) sv.disabled = false; }
    };
    const sv = $('#scsave');
    if (sv) sv.onclick = () => { sv.disabled = true; go2(gs.concat([[+$('#sc0').value, +$('#sc1').value, $('#capped').checked ? 1 : 0]])); };
    const un = $('#scundo'); if (un) un.onclick = () => { un.disabled = true; go2(gs.slice(0, -1)); };
  };
  draw();
}
document.addEventListener('click', e => {
  const s = e.target.closest('[data-score]'); if (s) { openScore(s.dataset.score); return; }
  const c = e.target.closest('[data-clear]'); if (c && confirm('Clear this score?')) act({ type: 'clearScore', matchId: c.dataset.clear });
});

// ---------- ADMIN
function renderAdmin() {
  const tabs = [['board', 'Board'], ['players', `Players (${S.players.filter(p => p.active && !p.removed).length})`], ['courts', `Courts (${S.courts.length})`], ['settings', 'Settings'], ['share', 'Share'], ['data', 'Data']];
  let h = `<div class="tabs noprint" role="tablist">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${tab === k}" data-tab="${k}">${l}</button>`).join('')}</div>`;
  h += ({ board: adminBoard, players: adminPlayers, courts: adminCourts, settings: adminSettings, share: adminShare, data: adminData }[tab] || adminBoard)();
  app.innerHTML = h;
  app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; LS.set('pz-tab', tab); render(); window.scrollTo(0, 0); });
  bindAdmin();
}
function checklist() {
  const items = [];
  const act = S.players.filter(p => p.active && !p.removed).length;
  if (!S.players.length) items.push('Add players on the <b>Players</b> tab.');
  else if (act < 2) items.push('Check players in on the <b>Players</b> tab.');
  if (!S.courts.length) items.push('Pick court numbers on the <b>Courts</b> tab.');
  return items;
}
function endSessionCard() {
  return `<div class="card row" style="border-width:2px;border-color:var(--brand)"><span class="grow"><b>Done playing?</b> End the session to drop any unplayed rounds (including a generated next round with no scores) and freeze the standings. You can reopen it later.</span><button class="btn" data-act="endSession">End session</button></div>`;
}
function endedBanner(opts) {
  const when = S.endedAt ? ' · ' + new Date(S.endedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  const reopen = opts && opts.reopen ? `<div class="row"><button class="btn sec" data-act="reopen">Reopen session</button></div>` : '';
  return `<div class="card"><h1 style="margin-top:0">Final results</h1><p>This session has ended${when}. Standings are from the completed rounds only. Unplayed rounds were removed.</p>${reopen}</div>`;
}
function adminBoard() {
  if (S.ended) {
    const done = S.rounds.filter(r => r.status === 'done' || r.matches.some(m => m.status === 'final')).slice().reverse();
    return endedBanner({ reopen: true }) + podiumHTML() + `<h2>Final standings</h2><div class="card">${standingsTable()}</div>`
      + (done.length ? `<h2>Rounds</h2>${done.map(r => `<details class="card" open><summary><b>${esc(roundLabel(r))}</b> · ${r.matches.filter(m => m.status === 'final').length}/${r.matches.length} scored</summary><div class="courts" style="margin-top:8px">${r.matches.map(m => courtCard(r, m, { scorable: false, admin: false })).join('')}</div>${sittingBox(r, 'Sat out')}</details>`).join('')}` : '');
  }
  const c = cur(), u = upc();
  let h = '';
  const hasResults = S.rounds.some(r => r.matches.some(m => m.status === 'final'));
  if (hasResults) h += endSessionCard();
  if (S.demo) h += `<div class="warnbox">This is a <b>demo session</b> with made-up names. Delete it on the Data tab when you're done exploring.</div>`;
  const todo = checklist();
  if (!c && !S.rounds.some(r => r.status === 'done')) {
    h += `<div class="card"><h1>Ready to play?</h1>${todo.length ? '<ol>' + todo.map(t => `<li>${t}</li>`).join('') + '</ol>' : `<p>${S.players.filter(p => p.active && !p.removed).length} players checked in on courts ${S.courts.join(', ')}.</p>`}<div class="row" style="margin:8px 0"><b>Format:</b>${fmtSeg(u)}</div><p class="small muted">${FMT_HELP[fmtNow()]}</p><div class="row" style="margin:8px 0"><label><b>Match length:</b> <select id="bestofsel" aria-label="Match length"><option value="1" ${S.settings.bestOf === 1 || !S.settings.bestOf ? 'selected' : ''}>Single game</option><option value="3" ${S.settings.bestOf === 3 ? 'selected' : ''}>Best of 3</option><option value="5" ${S.settings.bestOf === 5 ? 'selected' : ''}>Best of 5</option></select></label></div><div class="row" style="margin:8px 0"><label><b>Rank by:</b> <select id="rankbysel" aria-label="Rank by"><option value="wins" ${rankBy() === 'wins' ? 'selected' : ''}>Wins</option><option value="points" ${rankBy() === 'points' ? 'selected' : ''}>Total points</option><option value="diff" ${rankBy() === 'diff' ? 'selected' : ''}>Point differential</option></select></label></div><button class="btn" data-act="start" ${todo.length ? 'disabled' : ''}>▶ Start round 1</button></div>`;
  }
  if (c) {
    const outIn = [...c.matches.flatMap(m => [...m.t1, ...m.t2])].filter(id => !P(id).active);
    const left = c.matches.filter(m => m.status !== 'final').length;
    h += `<h2>Now playing · ${esc(roundLabel(c))} ${timerHTML(c)}</h2>`;
    if (outIn.length) h += `<div class="warnbox">${outIn.map(nm).join(', ')} ${outIn.length > 1 ? 'are' : 'is'} checked out but still on a court. Use <b>Sub / swap</b> below to bring in a sitter.</div>`;
    h += `<div class="courts">${c.matches.map(m => courtCard(c, m, { scorable: true, admin: true, pickLen: true })).join('')}</div>${sittingBox(c)}`;
    h += swapUI(c);
    h += `<div class="card row">${left ? `<span class="grow">${left} game${left > 1 ? 's' : ''} still playing</span><button class="btn sec" data-act="advanceForce">Advance anyway</button>` : `<span class="grow"><b>All scores in.</b></span><button class="btn" data-act="advance">Next round ▶</button>`}<button class="btn sec sm" data-act="startTimer">Restart timer</button></div>`;
  } else if (S.rounds.some(r => r.status === 'done') && !c) {
    h += `<div class="card row"><span class="grow">No round on court.</span><button class="btn" data-act="advance">Start next round ▶</button></div>`;
  }
  if (S.rounds.length) {
    h += `<h2>Up next ${u ? '· ' + esc(roundLabel(u)) : ''}</h2>`;
    h += `<div class="card"><div class="row"><span><b>Next round type:</b></span>${fmtSeg(u)}<button class="btn sec sm" data-act="regen">↻ Reshuffle</button></div>
    <p class="small muted">${S.nextMode === 'bonus' ? 'Bonus = high with high by current standings.' : FMT_HELP[fmtNow()]} Changing the type only affects rounds that haven’t started.</p>
    <div class="row"><b>Medal matches:</b><select id="medfmt"><option value="individuals">Top 4: #1+#4 vs #2+#3 (bronze #5–8)</option><option value="mixed">Mixed: top 2 men + top 2 women</option><option value="teams">Fixed teams: #1 vs #2 (bronze #3 vs #4)</option></select><button class="btn sec sm" data-act="medal">🥇 Set up medal round</button>${u && u.type === 'medal' ? '<button class="btn bad sm" data-act="cancelMedal">Cancel medal round</button>' : ''}</div></div>`;
    if (u && nextPending(u)) h += `<p class="muted">${NEXT_PENDING}</p>`;
    else if (u) h += `${(u.notes || []).map(n => `<div class="warnbox">${esc(n)}</div>`).join('')}<div class="courts next-mini">${u.matches.map(m => courtCard(u, m, { pickLen: true })).join('')}</div>${sittingBox(u, 'Sitting next')}${swapUI(u)}`;
    else if (S.nextMode === 'none') h += `<p class="muted">Medal round is the last round. Pick a type above to add more rounds.</p>`;
    else if (S.lastNote) h += `<div class="warnbox">${esc(S.lastNote)}</div>`;
  }
  h += podiumHTML();
  h += `<h2>Standings</h2><div class="card">${standingsTable()}</div>`;
  const done = S.rounds.filter(r => r.status === 'done').reverse();
  if (done.length) h += `<h2>Earlier rounds</h2>${done.map(r => `<details class="card"><summary><b>${esc(roundLabel(r))}</b> · ${r.matches.filter(m => m.status === 'final').length}/${r.matches.length} scored</summary><div class="courts" style="margin-top:8px">${r.matches.map(m => courtCard(r, m, { scorable: true, admin: true })).join('')}</div>${sittingBox(r, 'Sat out')}</details>`).join('')}`;
  return h;
}
function swapUI(r) {
  const inRound = [...r.matches.flatMap(m => [...m.t1, ...m.t2]), ...r.sitting];
  const others = S.players.filter(p => !p.removed && !inRound.includes(p.id));
  const opt = ids => ids.map(id => `<option value="${id}">${nm(id)}${P(id).active ? '' : ' (out)'}</option>`).join('');
  return `<details class="card"><summary><b>Sub / swap players</b> <span class="small muted">(${r.status === 'playing' ? 'this round' : 'next round'})</span></summary><p class="small muted">Swap any two people. Pick a sitter to sub them in; the other person sits.</p><div class="row"><select data-swapa="${r.id}" aria-label="Player out">${opt(inRound)}</select><span>⇄</span><select data-swapb="${r.id}" aria-label="Player in">${opt([...r.sitting, ...inRound.filter(x => !r.sitting.includes(x))])}${others.length ? `<optgroup label="Not in round">${opt(others.map(p => p.id))}</optgroup>` : ''}</select><button class="btn sm" data-swap="${r.id}">Swap</button></div></details>`;
}
function adminPlayers() {
  const ps = S.players.filter(p => !p.removed);
  const st = new Map(S.standings.map(s => [s.id, s]));
  const playedRounds = S.rounds.filter(r => r.type !== 'medal' && r.status !== 'upcoming').length;
  const gps = ps.map(p => (st.get(p.id) || {}).gp || 0), sits = ps.map(p => (st.get(p.id) || {}).sits || 0);
  const teamOf = id => S.teams.find(t => t.p1 === id || t.p2 === id);
  const cnt = g => ps.filter(p => p.active && p.g === g).length;
  let h = `<div class="card"><h2 style="margin-top:0">Add players</h2><p class="small muted">One per line. Add <b>, M</b> or <b>, F</b> after a name for mixed pairing (e.g. <i>Sam, F</i>).</p><textarea data-keep="bulk" id="bulk" placeholder="Alex, M&#10;Jordan, F&#10;Casey"></textarea><div class="row" style="margin-top:8px"><button class="btn" data-act="bulkAdd">Add players</button></div></div>`;
  h += `<div class="card"><div class="row"><h2 class="grow" style="margin:0">Roster</h2><span class="pill">${ps.filter(p => p.active).length} in · ${cnt('M')} M · ${cnt('F')} F</span></div><div class="row" style="margin:8px 0"><button class="btn sec sm" data-act="allIn">Check all in</button><button class="btn sec sm" data-act="allOut">Check all out</button></div>
  <p class="small muted">Tap <b>In/Out</b> for late arrivals and no-shows (the next round updates automatically). If someone leaves for the rest of the session, use <b>Leave</b> — optionally with a replacement who takes their remaining games. That is different from <b>Sub / swap</b> on the Board, which is a one-game fill-in. Games/Sat columns help you spot fairness gaps${playedRounds ? ` (${playedRounds} rounds so far)` : ''}.</p><div class="plist">`;
  const maxG = Math.max(0, ...gps), minG = Math.min(...gps.length ? gps : [0]);
  for (const p of ps.sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name))) {
    const s = st.get(p.id) || { gp: 0, sits: 0 }, t = teamOf(p.id);
    const low = p.active && maxG - s.gp >= 2;
    const leftTag = p.leftFromRound ? `<span class="pill">Left from r${p.leftFromRound}${p.replacedBy ? ' · ' + nm(p.replacedBy) : ''}</span>` : (p.joinedFromRound ? `<span class="pill">In from r${p.joinedFromRound}</span>` : '');
    const partner = t ? (t.p1 === p.id ? t.p2 : t.p1) : null;
    const partnerName = partner ? P(partner).name : '';
    const teamLabel = partner ? ('Fixed team with ' + partnerName) : '';
    const teamIcon = partner ? `<button type="button" class="pl-team" data-teaminfo="${p.id}" title="${esc(teamLabel)}" aria-label="${esc(teamLabel)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M10 13a5 5 0 0 0 7.55.54l1.91-1.91a5 5 0 0 0-7.07-7.07L11 5.66M14 11a5 5 0 0 0-7.55-.54L4.54 12.4a5 5 0 0 0 7.07 7.07L13 18.34"/></svg></button>` : '';
    const leaveBtn = S.ended ? '' : `<button class="btn sec sm" data-leave="${p.id}">Leave</button>`;
    h += `<div class="pl ${p.active ? '' : 'out'}"><button class="btn sm ${p.active ? '' : 'sec'}" data-in="${p.id}" aria-pressed="${p.active}" style="min-width:64px">${p.active ? 'In' : 'Out'}</button><div class="pl-name${partner ? ' has-team' : ''}"><div class="pl-namefield"><input class="nm" data-pname="${p.id}" value="${esc(p.name)}" aria-label="Name">${teamIcon}</div>${leftTag}${leaveBtn}</div><div class="pl-right"><div class="seg" role="group" aria-label="Gender">${['M', 'F', ''].map(g => `<button data-g="${g}" data-pid="${p.id}" aria-pressed="${p.g === g}">${g || '–'}</button>`).join('')}</div><span class="pl-stat small" title="games played / rounds sat"><span class="fair" style="${low ? 'background:var(--warn);color:#fff' : ''}">${s.gp}</span> games · ${s.sits} sat</span><button class="btn bad sm" data-rm="${p.id}" aria-label="Remove ${esc(p.name)}">✕</button></div></div>`;
  }
  h += `</div></div>`;
  const free = ps.filter(p => !teamOf(p.id));
  h += `<div class="card"><h2 style="margin-top:0">Fixed teams</h2><p class="small muted">Partners who stay together all session. They sit out together when needed, or you can sub with Sub / swap.</p>${S.teams.map(t => `<div class="row" style="padding:6px 0"><span class="grow"><b>${nm(t.p1)} &amp; ${nm(t.p2)}</b></span><button class="btn bad sm" data-unteam="${t.id}">Split</button></div>`).join('') || '<p class="muted">None yet.</p>'}
  <div class="row"><select id="tm1" aria-label="Team player 1"><option value="">Player 1</option>${free.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><select id="tm2" aria-label="Team player 2"><option value="">Player 2</option>${free.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button class="btn sm" data-act="team">Make team</button></div></div>`;
  const removed = S.players.filter(p => p.removed);
  if (removed.length) h += `<p class="small muted">Removed (kept for history): ${removed.map(p => esc(p.name)).join(', ')}</p>`;
  return h;
}
function adminCourts() {
  const set = new Set(S.courts);
  const nums = [...Array.from({ length: 15 }, (_, i) => i + 1), ...S.courts.filter(n => n > 15)];
  const uniq = [...new Set(nums)];
  return `<div class="card"><h2 style="margin-top:0">Courts in use</h2><p class="small muted">You can change courts mid-session: drop one, add one, or swap (for example 15 → 12). Finished rounds keep their original court numbers. If the current round is on a court you're retiring and has no scores yet, you'll be asked whether to reassign it. If some games already have scores, those courts stay as they are and the new list starts with the next unplayed round.</p><div class="cgrid">${uniq.map(n => `<button data-court="${n}" aria-pressed="${set.has(n)}" ${S.ended ? 'disabled' : ''}>${n}</button>`).join('')}</div>
  <div class="row" style="margin-top:12px"><input id="courtlist" data-keep="courtlist" placeholder="e.g. 6, 7, 12" value="${esc(S.courts.join(', '))}" aria-label="Court numbers" ${S.ended ? 'disabled' : ''}><button class="btn sm" data-act="setCourts" ${S.ended ? 'disabled' : ''}>Set courts</button></div>
  <p><b>Using:</b> ${S.courts.length ? S.courts.map(c => `<span class="pill">Court ${c}</span>`).join(' ') : '<span class="muted">none</span>'}</p></div>
  ${courtOrderCard()}`;
}
function courtOrderCard() {
  if (!S.courts.length) return '';
  const ord = window.PLEngine.orderedCourts(S);
  const f = fmtNow();
  return `<div class="card" id="courtorder"><h2 style="margin-top:0">Court order (top court first)</h2><p class="small muted">Used by the <b>Up &amp; down ladder</b> and <b>Match by record</b> formats: the top court is where winners climb to (ladder) or the best records play (by record). ${f === 'rotate' ? 'Your current format is Rotate, so this only matters if you switch.' : 'Changes apply from the next round that hasn’t started.'}</p>
  <ol class="corder">${ord.map((c, i) => `<li><span class="pill ${i === 0 ? 'gold' : ''}">${i === 0 ? '▲ ' : ''}Court ${c}</span><span class="corder-btns"><button class="btn sec sm" data-cup="${c}" ${i === 0 || S.ended ? 'disabled' : ''} aria-label="Move court ${c} up">↑</button><button class="btn sec sm" data-cdown="${c}" ${i === ord.length - 1 || S.ended ? 'disabled' : ''} aria-label="Move court ${c} down">↓</button></span></li>`).join('')}</ol>
  <div class="row"><button class="btn sec sm" data-corder="asc" ${S.ended ? 'disabled' : ''}>Lowest number on top</button><button class="btn sec sm" data-corder="desc" ${S.ended ? 'disabled' : ''}>Highest number on top</button></div></div>`;
}
function adminSettings() {
  const s = S.settings;
  const sel = (id, opts, v) => `<select id="${id}">${opts.map(([k, l]) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const ck = (id, v, l) => `<label class="chk"><input type="checkbox" id="${id}" ${v ? 'checked' : ''}> ${l}</label>`;
  return `<div class="card"><h2 style="margin-top:0">Session</h2><div class="row"><input id="sname" data-keep="sname" value="${esc(S.name)}" aria-label="Session name" class="grow"><button class="btn sm" data-act="rename">Rename</button></div></div>
  <div class="card"><h2 style="margin-top:0">Ranking</h2><label>Rank by ${sel('rankBy', [['wins', 'Wins (win %, default)'], ['points', 'Total points scored'], ['diff', 'Point differential']], rankBy())}</label><p class="small muted">Points follow the person across partners. Ranking drives the standings, bonus rounds, medal seeding and the ladder's first round. You can change it any time.</p>${rankBy() !== 'wins' ? `<p class="small" id="equalhint">${S.settings.winBy === 1 && !S.settings.timeCapMin ? 'Games are equal length (win by 1, no time cap): good for points.' : 'Points are fairest when every game is the same length.'} ${S.settings.winBy === 1 && !S.settings.timeCapMin ? '' : '<button class="btn sec sm" data-act="equalGames">Use equal-length games</button>'}</p>` : ''}</div>
  <div class="card"><h2 style="margin-top:0">Format</h2><label>Regular rounds ${sel('format', [['rotate', 'Rotate partners (fair sit-outs, fewest repeats)'], ['ladder', 'Up & down ladder (winners up, losers down)'], ['swiss', 'Match by record (similar records play each other)']], fmtNow())}</label><p class="small muted">You can change this mid-session; it only affects rounds that haven’t started. Court order for the ladder is on the Courts tab.</p></div>
  <div class="card"><h2 style="margin-top:0">Games</h2><div class="row"><label>Game to ${sel('gameTo', [[11, '11'], [15, '15'], [21, '21'], [7, '7'], [9, '9']], s.gameTo)}</label><label>Win by ${sel('winBy', [[2, '2'], [1, '1']], s.winBy)}</label><label>Time cap ${sel('timeCapMin', [[0, 'none'], [10, '10 min'], [12, '12 min'], [15, '15 min'], [18, '18 min'], [20, '20 min'], [25, '25 min']], s.timeCapMin)}</label></div>
  <div class="row" style="margin-top:8px"><label>Match length ${sel('bestOf', [[1, 'Single game'], [3, 'Best of 3'], [5, 'Best of 5']], s.bestOf || 1)}</label><label>Medal / finale games ${sel('bestOfMedal', [[1, 'Single game'], [3, 'Best of 3'], [5, 'Best of 5']], s.bestOfMedal || 1)}</label></div><p class="small muted">A series ends when one side wins 2 games (best of 3) or 3 games (best of 5). Standings count match wins; every game's points count toward points and point differential. Changing this only affects rounds that haven’t started; you can also set the length per court on the Board.</p>
  ${ck('autoAdvance', s.autoAdvance, 'Auto-start the next round when every court has reported')}
  ${ck('allowPlayerScores', s.allowPlayerScores, 'Players can enter their own scores (final right away; you can edit or clear any score)')}
  ${ck('preferMixed', s.preferMixed, 'Prefer mixed pairs (one M + one F) when possible')}
  ${ck('medalCounts', s.medalCounts, 'Count medal games in standings')}
  <label>Leftover players when a court can't fill: ${sel('smallCourt', [['auto', '2 → singles, 3 → cut-throat'], ['singles', '2 → singles only'], ['off', 'They sit out']], s.smallCourt)}</label>
  <div class="row" style="margin-top:10px"><button class="btn" data-act="saveSettings">Save settings</button></div></div>`;
}
function adminShare() {
  if (LOCAL) return `<div class="card"><h2 style="margin-top:0">Offline mode</h2><p>This copy runs only on this device, so players can't open it on their phones or enter their own scores. You enter scores here. Show players the <b>TV</b> view, or the <b>Player</b> view on this device.</p><div class="row"><a class="btn" href="#/tv">TV view</a><a class="btn sec" href="#/player">Player view</a><a class="btn sec" href="#/admin">Organizer</a></div><p class="small muted">Tip: open TV view in a second browser tab or on a tablet mirrored to a TV; it updates as you score.</p></div>`;
  const pl = playerLink(), tv = abs(sl(S.id, 'tv')), ad = abs(sl(S.id, 'admin', KEY));
  const row = (l, u) => `<div style="margin:8px 0"><b>${l}</b><div class="copyrow"><input readonly value="${esc(u)}" aria-label="${l}"><button class="btn sm" data-copy="${esc(u)}">Copy</button></div></div>`;
  return `<div class="card"><h2 style="margin-top:0">Player link</h2><p>Text this to players or let them scan the QR. They can see their next game and enter scores.</p>${row('Player view', pl)}<div class="row"><button class="btn" id="sharebtn">Share…</button><a class="btn sec" href="${esc(tv)}" target="_blank" rel="noopener">Open TV mode</a></div><div style="margin-top:12px">${qrImg(pl, 240)}</div></div>
  <div class="card">${row('TV / big screen', tv)}</div>
  <div class="card"><h2 style="margin-top:0">Organizer link — keep private</h2><p class="small muted">Anyone with this link can change the session. Bookmark it.</p>${row('Organizer', ad)}</div>`;
}
function adminData() {
  const endBit = S.ended
    ? `<div class="card"><h2 style="margin-top:0">Session ended</h2><p class="small muted">Standings are frozen. Export still works. Reopen to make changes or add rounds.</p><button class="btn sec" data-act="reopen">Reopen session</button></div>`
    : (S.rounds.some(r => r.matches.some(m => m.status === 'final')) ? `<div class="card"><h2 style="margin-top:0">End session</h2><p class="small muted">Drops unplayed rounds (including a generated next round with no scores) and freezes the standings. You can reopen later.</p><button class="btn" data-act="endSession">End session</button></div>` : '');
  return endBit + `<div class="card"><h2 style="margin-top:0">Export & print</h2><div class="row">${LOCAL || REMOTE ? '<button class="btn" data-act="csvLocal">⬇ CSV of all results</button>' : `<a class="btn" href="/api/s/${S.id}/export.csv">⬇ CSV of all results</a>`}<label class="btn sec" for="csvfile">⬆ Import CSV</label><input id="csvfile" class="file-sr" type="file" accept=".csv,text/csv,text/plain" aria-label="Import CSV"><a class="btn sec" href="${vlink('print')}" ${LOCAL ? '' : 'target="_blank" rel="noopener"'}>🖨 Printable schedule</a></div><p class="small muted">Import creates a <b>new</b> session from a CSV exported here (current or earlier exports) and leaves this one as is.</p></div>
  <div class="card"><h2 style="margin-top:0">Undo</h2><p class="small muted">Rolls back the last change (including a score a player just entered).</p><button class="btn sec" data-act="undo">↶ Undo last change</button></div>
  <div class="card"><h2 style="margin-top:0">Recent activity</h2>${(S.log || []).slice(-15).reverse().map(l => `<div class="small">${new Date(l.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} — ${esc(l.msg)}</div>`).join('') || '<p class="muted">Nothing yet.</p>'}</div>
  <div class="card"><h2 style="margin-top:0">New session</h2><p class="small muted">For another day: copies players (all checked out), fixed teams, courts and settings. No games.</p><div class="row"><input id="newname" data-keep="newname" placeholder="Session name" aria-label="New session name"><button class="btn sec" data-act="newCopy">Create</button></div></div>
  <div class="card"><h2 style="margin-top:0">Danger zone</h2><div class="row"><button class="btn warn" data-act="reset">Reset games (keep players)</button><button class="btn bad" data-act="delete">Delete session</button></div></div>`;
}

async function applyCourts(courts) {
  if (S.ended) { toast('This session has ended. Reopen it to make changes.'); return; }
  const plan = window.PLEngine.courtChangePlan(S, courts);
  if (!plan.courts.length && (cur() || (S.rounds || []).some(r => r.status !== 'upcoming'))) return toast('Keep at least one court while a session is in progress.');
  const close = () => { const modal = $('#modal'); modal.hidden = true; modal.innerHTML = ''; };
  if (plan.retiredInCurrent.length && !plan.currentHasScores) {
    const remapTxt = plan.canRemap && plan.remap ? Object.keys(plan.remap).map(k => 'court ' + k + ' → ' + plan.remap[k]).join(', ') : '';
    const modal = $('#modal'); modal.hidden = false;
    modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="Change courts"><h2 style="margin-top:0">Change courts?</h2>
      <p>The current round is using <b>${plan.retiredInCurrent.map(n => 'court ' + n).join(', ')}</b>, and it has no scores yet.</p>
      <p class="small muted">Finished rounds keep their original court numbers either way.</p>
      <div class="row" style="margin-top:12px"><button class="btn grow" id="creassign">Reassign this round${remapTxt ? ' (' + esc(remapTxt) + ')' : ''}</button></div>
      <div class="row" style="margin-top:8px"><button class="btn sec grow" id="ckeep">Keep this round; use new courts next</button></div>
      <div class="row" style="margin-top:8px"><button class="btn sec" id="ccancel">Cancel</button></div></div>`;
    $('#ccancel').onclick = close; modal.onclick = e => { if (e.target === modal) close(); };
    $('#creassign').onclick = async () => { try { await act({ type: 'setCourts', courts: plan.courts, reassignCurrent: true }); } finally { close(); } };
    $('#ckeep').onclick = async () => { try { await act({ type: 'setCourts', courts: plan.courts, reassignCurrent: false }); } finally { close(); } };
    return;
  }
  if (plan.retiredInCurrent.length && plan.currentHasScores) {
    if (!confirm('Court ' + plan.retiredInCurrent.join(', ') + ' already has a game in this round with scores entered. Those games will stay as they are. The new courts will be used from the next unplayed round.')) return;
  }
  await act({ type: 'setCourts', courts: plan.courts, reassignCurrent: false });
}

function openLeave(pid) {
  if (S.ended) { toast('This session has ended. Reopen it to make changes.'); return; }
  const p = P(pid); if (!p || p.name === '?') return;
  const rounds = (S.rounds || []).filter(r => r.status !== 'upcoming');
  const curR = cur();
  const def = curR ? curR.n : (rounds.length ? rounds[rounds.length - 1].n : 1);
  const opts = [];
  const maxN = Math.max(def, ...rounds.map(r => r.n), 1);
  for (let n = 1; n <= maxN + 1; n++) {
    const r = (S.rounds || []).find(x => x.n === n && x.status !== 'upcoming');
    const label = r ? ('Round ' + n + (r.status === 'playing' ? ' (current)' : r.status === 'done' ? ' (played)' : '')) : ('Round ' + n + (n === def ? ' (current)' : ''));
    opts.push(`<option value="${n}" ${n === def ? 'selected' : ''}>${label}</option>`);
  }
  const modal = $('#modal'); modal.hidden = false;
  modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="Player leaving"><h2 style="margin-top:0">${esc(p.name)} is leaving early</h2>
    <p class="small muted">This is a mid-session roster change, not a one-game fill-in. For a one-game sub, use <b>Sub / swap</b> on the Board.</p>
    <label class="grow">First round they miss
      <select id="leavefrom" aria-label="First round they miss">${opts.join('')}</select>
    </label>
    <div class="card" style="margin:12px 0">
      <label class="chk"><input type="radio" name="leavemode" id="leavenone" value="none" checked> No replacement — they sit out from that round on, and later unplayed rounds are rebuilt for everyone still here.</label>
      <label class="chk"><input type="radio" name="leavemode" id="leaverep" value="rep"> Replace with a new player, who takes ${esc(p.name)}'s remaining assignments from that round on. ${esc(p.name)} keeps earlier results. Both names stay in the standings.</label>
      <div id="repfields" hidden style="margin-top:8px">
        <div class="row"><input id="repname" placeholder="Replacement name" aria-label="Replacement name" class="grow">
        <div class="seg" role="group" aria-label="Replacement gender"><button type="button" data-repg="M">M</button><button type="button" data-repg="F">F</button><button type="button" data-repg="" aria-pressed="true">–</button></div></div>
      </div>
    </div>
    <div id="leaveerr" class="warnbox" hidden></div>
    <div class="row" style="margin-top:12px"><button class="btn grow" id="leaveok">Confirm</button><button class="btn sec" id="leavecancel">Cancel</button></div></div>`;
  const close = () => { modal.hidden = true; modal.innerHTML = ''; };
  let repG = '';
  const sync = () => { $('#repfields').hidden = !$('#leaverep').checked; };
  $('#leavenone').onchange = sync; $('#leaverep').onchange = sync;
  modal.querySelectorAll('[data-repg]').forEach(b => b.onclick = () => { repG = b.dataset.repg; modal.querySelectorAll('[data-repg]').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false')); });
  $('#leavecancel').onclick = close; modal.onclick = e => { if (e.target === modal) close(); };
  $('#leaveok').onclick = async () => {
    const fromRound = +$('#leavefrom').value;
    const a = { type: 'leavePlayer', pid, fromRound };
    if ($('#leaverep').checked) {
      const name = ($('#repname').value || '').trim();
      if (!name) { const box = $('#leaveerr'); box.hidden = false; box.textContent = 'Type a name for the replacement, or choose “No replacement”.'; return; }
      a.replacement = { name, g: repG };
    }
    if (!confirm($('#leaverep').checked
      ? `${p.name} will leave starting in round ${fromRound}. ${($('#repname').value || '').trim()} will take their remaining assignments. This can be undone from the Data tab.`
      : `${p.name} will leave starting in round ${fromRound} with no replacement. Later unplayed rounds will be rebuilt. This can be undone from the Data tab.`)) return;
    const btn = $('#leaveok'); btn.disabled = true;
    try { await act(a); close(); toast('Roster updated'); }
    catch (e) { btn.disabled = false; const box = $('#leaveerr'); box.hidden = false; box.textContent = e.message; }
  };
}

function bindAdmin() {
  app.querySelectorAll('[data-act]').forEach(b => b.onclick = () => adminAct(b.dataset.act, b));
  app.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => act({ type: 'setNextMode', mode: b.dataset.mode }));
  app.querySelectorAll('[data-fmt]').forEach(b => b.onclick = () => act({ type: 'settings', settings: { format: b.dataset.fmt }, pickNext: true }));
  app.querySelectorAll('[data-mbo]').forEach(sel => sel.onchange = () => act({ type: 'setMatchBestOf', matchId: sel.dataset.mbo, bestOf: +sel.value }));
  const bos = $('#bestofsel'); if (bos) bos.onchange = () => act({ type: 'settings', settings: { bestOf: +bos.value } });
  const rbs = $('#rankbysel'); if (rbs) rbs.onchange = () => act({ type: 'settings', settings: { rankBy: rbs.value } });
  const setOrder = ord => act({ type: 'settings', settings: { courtOrder: ord } });
  app.querySelectorAll('[data-cup],[data-cdown]').forEach(b => b.onclick = () => { const ord = window.PLEngine.orderedCourts(S); const c = +(b.dataset.cup || b.dataset.cdown), i = ord.indexOf(c), j = b.dataset.cup ? i - 1 : i + 1; if (i < 0 || j < 0 || j >= ord.length) return; [ord[i], ord[j]] = [ord[j], ord[i]]; setOrder(ord); });
  app.querySelectorAll('[data-corder]').forEach(b => b.onclick = () => setOrder(S.courts.slice().sort((x, y) => b.dataset.corder === 'asc' ? x - y : y - x)));
  app.querySelectorAll('[data-in]').forEach(b => b.onclick = () => act({ type: 'updatePlayer', pid: b.dataset.in, active: b.getAttribute('aria-pressed') !== 'true' }, true));
  app.querySelectorAll('[data-g]').forEach(b => b.onclick = () => act({ type: 'updatePlayer', pid: b.dataset.pid, g: b.dataset.g }, true));
  app.querySelectorAll('[data-pname]').forEach(i => i.onchange = () => act({ type: 'updatePlayer', pid: i.dataset.pname, name: i.value }, true));
  app.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { if (confirm(`Remove ${P(b.dataset.rm).name}? If they already played and are leaving early, use Leave instead.`)) act({ type: 'removePlayer', pid: b.dataset.rm }); });
  app.querySelectorAll('[data-leave]').forEach(b => b.onclick = () => openLeave(b.dataset.leave));
  app.querySelectorAll('[data-teaminfo]').forEach(b => b.onclick = () => toast(b.getAttribute('aria-label') || 'Fixed team'));
  app.querySelectorAll('[data-unteam]').forEach(b => b.onclick = () => act({ type: 'unsetTeam', teamId: b.dataset.unteam }));
  app.querySelectorAll('[data-court]').forEach(b => b.onclick = () => { if (S.ended) return; const n = +b.dataset.court; const c = new Set(S.courts); c.has(n) ? c.delete(n) : c.add(n); applyCourts([...c]); });
  app.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copy(b.dataset.copy));
  app.querySelectorAll('[data-swap]').forEach(b => b.onclick = () => { const id = b.dataset.swap; act({ type: 'swap', roundId: id, a: $(`[data-swapa="${id}"]`).value, b: $(`[data-swapb="${id}"]`).value }); });
  const sb = $('#sharebtn'); if (sb) sb.onclick = sharePlayer;
  const fi = $('#csvfile'); if (fi) fi.onchange = () => { if (fi.files && fi.files[0]) importCsvFile(fi.files[0]).finally(() => { fi.value = ''; }); };
}
async function adminAct(k) {
  try {
    switch (k) {
      case 'start': await act({ type: 'start' }); break;
      case 'advance': await act({ type: 'advance' }); window.scrollTo(0, 0); break;
      case 'advanceForce': if (confirm('Some games have no score. Mark them skipped and start the next round?')) { await act({ type: 'advance', force: true }); window.scrollTo(0, 0); } break;
      case 'startTimer': await act({ type: 'startTimer' }); break;
      case 'regen': await act({ type: 'regenUpcoming' }); break;
      case 'medal': await act({ type: 'medal', format: $('#medfmt').value }); toast('Medal round is up next. Press Next round when ready.'); break;
      case 'cancelMedal': await act({ type: 'cancelMedal' }); break;
      case 'bulkAdd': {
        const lines = $('#bulk').value.split(/\n|;/).map(l => l.trim()).filter(Boolean);
        const players = lines.map(l => { const m = l.match(/^(.*?)[,\s]+\(?\s*(m|f|male|female|man|woman|w)\s*\)?$/i); if (m && m[1].trim()) { const g = m[2].toLowerCase(); return { name: m[1].trim(), g: g[0] === 'f' || g === 'w' || g === 'woman' ? 'F' : 'M' }; } return { name: l.replace(/,$/, '') }; });
        if (!players.length) return toast('Type at least one name.');
        await act({ type: 'addPlayers', players }); $('#bulk').value = ''; break;
      }
      case 'allIn': case 'allOut': for (const p of S.players.filter(p => !p.removed && p.active !== (k === 'allIn'))) await act({ type: 'updatePlayer', pid: p.id, active: k === 'allIn' }, true); toast('Done'); break;
      case 'team': await act({ type: 'setTeam', p1: $('#tm1').value, p2: $('#tm2').value }); break;
      case 'setCourts': await applyCourts($('#courtlist').value.split(/[^0-9]+/).filter(Boolean)); break;
      case 'equalGames': await act({ type: 'settings', settings: { winBy: 1, timeCapMin: 0 } }); toast('Games are now win by 1 with no time cap'); break;
      case 'rename': await act({ type: 'rename', name: $('#sname').value }); break;
      case 'saveSettings': await act({ type: 'settings', settings: { gameTo: +$('#gameTo').value, winBy: +$('#winBy').value, timeCapMin: +$('#timeCapMin').value, autoAdvance: $('#autoAdvance').checked, allowPlayerScores: $('#allowPlayerScores').checked, preferMixed: $('#preferMixed').checked, medalCounts: $('#medalCounts').checked, smallCourt: $('#smallCourt').value, format: $('#format').value, rankBy: $('#rankBy').value, bestOf: +$('#bestOf').value, bestOfMedal: +$('#bestOfMedal').value } }); break;
      case 'endSession': if (confirm('End this session? Unplayed rounds (including any with no scores) will be removed. Standings from the completed rounds will be frozen. You can reopen it later.')) { await act({ type: 'endSession' }); tab = 'board'; LS.set('pz-tab', tab); window.scrollTo(0, 0); } break;
      case 'reopen': await act({ type: 'reopen' }); toast('Session reopened'); break;
      case 'csvLocal': { const b = new Blob([REMOTE ? window.PLEngine.csv(S) : window.PLLocal.csv()], { type: 'text/csv' }); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'pickleball-zero-results.csv'; document.body.appendChild(a); a.click(); a.remove(); break; }
      case 'undo': await act({ type: 'undo' }); toast('Undone'); break;
      case 'reset': { const t = prompt('This clears every round and score but keeps players and courts. Type RESET to confirm.'); if (t === 'RESET') await act({ type: 'reset', confirm: 'RESET' }); break; }
      case 'delete': { const t = prompt('Delete this whole session for everyone? Type DELETE to confirm.'); if (t === 'DELETE') { await act({ type: 'deleteSession' }); forgetSession(S.id); if (LOCAL) { location.hash = '#/admin'; location.reload(); } else go(HOME); } break; }
      case 'newCopy': { const j = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name: $('#newname').value || 'Pickleball Zero', copyFrom: S.id, copyKey: KEY }) }); if (LOCAL) { location.hash = '#/admin'; location.reload(); break; } rememberSession(j.id, j.key, $('#newname').value || 'Pickleball Zero'); go(sl(j.id, 'admin', j.key)); break; }
    }
  } catch (e) { }
}
async function importCsvFile(file) {
  if (!file) return;
  let text = '';
  try { text = await file.text(); } catch (e) { toast('Could not read that file.'); return; }
  let result;
  try { result = window.PLEngine.importCsv(text, { name: file.name || '' }); }
  catch (e) { toast((e && e.message) || 'Could not import that CSV.', 5500); return; }
  const session = result && result.session, notes = (result && result.notes) || [];
  if (!session || (!(session.players && session.players.length) && !(session.rounds && session.rounds.length))) {
    toast('That file does not look like a results CSV from this app.'); return;
  }
  const name = (session.name || 'Imported session').slice(0, 40);
  try {
    const j = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name, importState: session }) });
    rememberSession(j.id, j.key, name);
    try { sessionStorage.setItem('pz-import-notes', JSON.stringify(notes)); } catch (e) { }
    if (LOCAL) { location.hash = '#/admin'; location.reload(); }
    else go(sl(j.id, 'admin', j.key));
  } catch (e) { toast((e && e.message) || 'Could not save the imported session.', 5500); }
}
function showImportNotes(notes) {
  if (!notes || !notes.length) return;
  const modal = $('#modal'); modal.hidden = false;
  modal.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="Import complete"><h2 style="margin-top:0">CSV imported</h2>
    <ul style="padding-left:1.2em">${notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>
    <div class="row" style="margin-top:12px"><button class="btn grow" id="impok">OK</button></div></div>`;
  const close = () => { modal.hidden = true; modal.innerHTML = ''; };
  $('#impok').onclick = close; modal.onclick = e => { if (e.target === modal) close(); };
}
function rememberSession(id, key, name) {
  if (!id) return;
  const l = LS.get('pz-mine', []).filter(x => x.id !== id);
  l.unshift({ id, key, name: name || 'Session', at: Date.now() });
  LS.set('pz-mine', l.slice(0, 30));
  if (key) LS.set('pz-key-' + id, key);
}
function forgetSession(id) {
  LS.set('pz-mine', LS.get('pz-mine', []).filter(x => x.id !== id));
  try { localStorage.removeItem('pz-key-' + id); localStorage.removeItem('pz-me-' + id); } catch (e) { }
}
function confirmForget(s) {
  const name = (s && s.name) || 'this session';
  if (!confirm('Remove “' + name + '” from this device’s list? This only hides it here. The session is not deleted, and anyone with the link can still open it.')) return;
  forgetSession(s.id);
  renderHome();
}
function mineRow(s, state) {
  const date = s.at ? new Date(s.at).toLocaleDateString() : '';
  let sub = `<span class="small muted">${esc(date)}</span>`;
  if (state === 'gone') sub = `<span class="small minerow-gone">No longer available</span>`;
  if (state === 'error') sub = `<span class="small muted">Couldn’t check this session</span>`;
  const rm = `<button type="button" class="btn sec sm minerm" data-forget="${esc(s.id)}" aria-label="Remove ${esc(s.name || 'session')} from this device">×</button>`;
  const links = state === 'gone'
    ? `<button type="button" class="btn sm sec" data-forget="${esc(s.id)}">Remove</button>`
    : `<a class="btn sm" href="${sl(s.id, 'admin', s.key)}">Organize</a><a class="btn sec sm" href="${sl(s.id)}">Player view</a>${rm}`;
  return `<div class="row minerow" data-sid="${esc(s.id)}"><span class="grow"><b>${esc(s.name || 'Session')}</b><br>${sub}</span><span class="mineacts">${links}</span></div>`;
}
function bindMineList() {
  app.querySelectorAll('[data-forget]').forEach(b => {
    b.onclick = ev => {
      ev.preventDefault(); ev.stopPropagation();
      const id = b.getAttribute('data-forget');
      const s = LS.get('pz-mine', []).find(x => x.id === id) || { id, name: 'this session' };
      confirmForget(s);
    };
  });
}
async function refreshMineList() {
  if (!REMOTE || !window.PLRemote || !window.PLRemote.rpc) return;
  const mine = LS.get('pz-mine', []);
  await Promise.all(mine.map(async s => {
    const rowEl = app.querySelector('.minerow[data-sid="' + s.id + '"]');
    try {
      const row = await window.PLRemote.rpc('pl_get_session', { p_id: s.id });
      if (!row) { if (rowEl) rowEl.outerHTML = mineRow(s, 'gone'); }
      else {
        if (row.name && row.name !== s.name) {
          const l = LS.get('pz-mine', []); const it = l.find(x => x.id === s.id);
          if (it) { it.name = row.name; LS.set('pz-mine', l); s = it; }
        }
        if (rowEl) rowEl.outerHTML = mineRow(s, 'ok');
      }
    } catch (e) {
      if (e && e.status === 404) { if (rowEl) rowEl.outerHTML = mineRow(s, 'gone'); }
      else if (rowEl) rowEl.outerHTML = mineRow(s, 'error');
    }
  }));
  bindMineList();
}

// ---------- TV
function renderTV() {
  document.body.classList.add('tv');
  if (S.ended) {
    app.innerHTML = `<div class="tvgrid"><div>${endedBanner()}${podiumHTML()}<h2>Final standings</h2><div class="card">${standingsTable()}</div></div></div>`;
    return;
  }
  const c = cur(), u = upc();
  app.innerHTML = `<div class="tvgrid"><div>${podiumHTML()}${c ? `<h1>Now playing · ${esc(roundLabel(c))} ${timerHTML(c)}</h1><div class="courts">${c.matches.map(m => courtCard(c, m, {})).join('')}</div>${sittingBox(c)}` : '<h1>Waiting for round 1…</h1>'}
  ${u ? (nextPending(u) ? `<h2>Up next · ${esc(roundLabel(u))}</h2><p class="muted">${NEXT_PENDING}</p>` : `<h2>Up next · ${esc(roundLabel(u))}</h2><div class="courts next-mini">${u.matches.map(m => courtCard(u, m, {})).join('')}</div>${sittingBox(u, 'Sitting next')}`) : ''}</div>
  <div><h2>Top players</h2><div class="card">${standingsTable(8)}</div><div class="card" style="text-align:center"><b>Scan for your next game & to enter scores</b><br>${qrImg(playerLink(), 220)}</div></div></div>`;
}
// ---------- PRINT
function renderPrint() {
  const rs = S.rounds.filter(r => r.status !== 'upcoming').concat(S.rounds.filter(r => r.status === 'upcoming'));
  app.innerHTML = `<div class="row noprint"><button class="btn" onclick="print()">🖨 Print</button><a class="btn sec" href="${vlink(LOCAL ? 'admin' : '')}">Back</a></div><h1>${esc(S.name)}</h1><p class="small">Courts ${S.courts.join(', ')} · game to ${S.settings.gameTo}, win by ${S.settings.winBy} · printed ${new Date().toLocaleString()}</p>
  ${rs.map(r => `<div class="card"><h3>${esc(roundLabel(r))}${r.status === 'upcoming' ? ' (up next)' : ''}</h3><table><thead><tr><th>Court</th><th>Team 1</th><th>Team 2</th><th>Score</th></tr></thead><tbody>${r.matches.map(m => `<tr><td>${esc(m.court)}</td><td style="text-align:left">${sideText(m.t1)}</td><td style="text-align:left">${sideText(m.t2)}</td><td>${m.status === 'final' ? (m.kind === 'cutthroat' ? m.scores.join('/') : m.s1 + '–' + m.s2) : '____'}</td></tr>`).join('')}</tbody></table>${r.sitting.length ? `<p class="small">Sitting: ${r.sitting.map(nm).join(', ')}</p>` : ''}</div>`).join('') || '<p>No rounds yet.</p>'}
  <h2>Standings</h2>${standingsTable()}`;
}
// ---------- HOME
function renderHome() {
  const mine = LS.get('pz-mine', []);
  $('#sessname').textContent = '';
  app.innerHTML = `<div class="card"><h1>🏓 Pickleball Zero</h1><p>Run a social round robin: fair sit-outs, rotating mixed partners, live scores from every phone, standings, bonus games and medal matches.</p>
  <div class="row"><input id="newname" placeholder="Session name (e.g. Saturday Mixed)" class="grow" aria-label="Session name"><button class="btn" id="create">Create session</button></div>
  <p class="small muted">You'll get a private organizer link and a player link to share. No accounts.</p>
  <div class="row"><button class="btn sec sm" id="demo">Try a demo session</button><label class="btn sec sm" for="csvfile">⬆ Import CSV</label><input id="csvfile" class="file-sr" type="file" accept=".csv,text/csv,text/plain" aria-label="Import CSV"></div>
  <p class="small muted">Have results from an earlier session? Import the CSV — it opens as a new session.</p></div>
  ${mine.length ? `<div class="card" id="minelist"><h2 style="margin-top:0">Your sessions on this device</h2><p class="small muted">This list lives on this phone or computer. Removing an entry here does not delete the session for anyone else.</p>${mine.map(s => mineRow(s)).join('')}</div>` : ''}`;
  bindMineList();
  if (REMOTE && mine.length) refreshMineList();
  $('#create').onclick = async () => { const name = $('#newname').value.trim() || 'Pickleball Zero'; const j = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name }) }); rememberSession(j.id, j.key, name); go(sl(j.id, 'admin', j.key)); };
  const fi = $('#csvfile'); if (fi) fi.onchange = () => { if (fi.files && fi.files[0]) importCsvFile(fi.files[0]).finally(() => { fi.value = ''; }); };
  $('#demo').onclick = async () => {
    const j = await api('/api/sessions', { method: 'POST', body: JSON.stringify({ name: 'DEMO – sample names', demo: true }) });
    KEY = j.key; route = { id: j.id };
    const names = 'Ava F,Mia F,Zoe F,Lily F,Nora F,Ruby F,Ivy F,Leo M,Max M,Sam M,Ben M,Eli M,Jay M'.split(',').map(x => { const [n, g] = x.split(' '); return { name: n, g }; });
    await api('/api/s/' + j.id + '/action', { method: 'POST', body: JSON.stringify({ type: 'addPlayers', players: names }) });
    await api('/api/s/' + j.id + '/action', { method: 'POST', body: JSON.stringify({ type: 'setCourts', courts: [6, 7, 8] }) });
    const st = await api('/api/s/' + j.id);
    const id = n => st.players.find(p => p.name === n).id;
    await api('/api/s/' + j.id + '/action', { method: 'POST', body: JSON.stringify({ type: 'setTeam', p1: id('Ava'), p2: id('Leo') }) });
    await api('/api/s/' + j.id + '/action', { method: 'POST', body: JSON.stringify({ type: 'setTeam', p1: id('Mia'), p2: id('Max') }) });
    rememberSession(j.id, j.key, 'DEMO – sample names'); go(sl(j.id, 'admin', j.key));
  };
}

// ---------- boot
function renderTermsPage() {
  document.body.classList.remove('tv');
  const href = (window.PZTerms && window.PZTerms.termsUrl) ? window.PZTerms.termsUrl() : 'terms.html';
  const back = LOCAL ? '<p><a href="#/admin">Back to the app</a></p>' : '<p><a href="./">Back to the app</a></p>';
  app.innerHTML = `<div class="terms-doc">${back}<div id="termsbody"></div></div>`;
  if (window.PZTerms && window.PZTerms.renderInto) window.PZTerms.renderInto($('#termsbody'));
  else app.querySelector('#termsbody').innerHTML = `<p><a href="${esc(href)}">Open the Terms of Use</a></p>`;
}
function boot() {
  route = parseRoute();
  if (route.view === 'terms') { renderTermsPage(); return; }
  if (window.PZTerms && !window.PZTerms.ok()) { window.PZTerms.ensure(() => boot()); return; }
  if (route.view === 'home') { renderHome(); return; }
  KEY = route.key;
  if (route.view === 'admin' && !KEY) { app.innerHTML = `<div class="card"><h1>Organizer key missing</h1><p>Open the full organizer link (it ends in <code>?key=…</code>). <a href="${sl(route.id)}">Player view</a></p></div>`; return; }
  load().then(st => {
    if (st === 'ok' && route.view === 'admin' && S) rememberSession(route.id, KEY, S.name);
    if (st === 'ok' && route.view !== 'print') startLive();
    let notes = null;
    try { notes = JSON.parse(sessionStorage.getItem('pz-import-notes') || 'null'); sessionStorage.removeItem('pz-import-notes'); } catch (e) { }
    if (!notes && S && S.importNotes) notes = S.importNotes;
    if (notes && notes.length) showImportNotes(notes);
  });
}
if (LOCAL || REMOTE) window.addEventListener('hashchange', () => { document.body.classList.remove('tv'); S = null; stopLive(); boot(); });
boot();
})();
