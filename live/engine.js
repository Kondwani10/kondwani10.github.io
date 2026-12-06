(function (root) {
'use strict';
const S = typeof module !== 'undefined' && module.exports ? require('./scheduler') : root.PLScheduler;
const rid = (n = 6) => { const a = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let s = ''; const r = new Uint8Array(n + 2); (root.crypto || require('crypto').webcrypto).getRandomValues(r); for (const x of r) s += a[x % a.length]; return s; };
function newSessionObj(id, adminKey, name, demo) {
  return {
    id, adminKey, name: name || 'Pickleball Zero', demo: !!demo, created: Date.now(), version: 1,
    settings: { gameTo: 11, winBy: 2, timeCapMin: 15, autoAdvance: false, preferMixed: true, smallCourt: 'auto', medalCounts: false, scoreMode: 'final', allowPlayerScores: true, format: 'rotate', courtOrder: [], rankBy: 'wins', bestOf: 1, bestOfMedal: 1 },
    players: [], teams: [], courts: [], rounds: [], nextMode: 'regular', log: [], medalFormat: null
  };
}
function publicView(s, admin) {
  const st = S.computeStandings(s);
  const o = { ...s, standings: st, teamStandings: S.teamStandings(s, st), serverTime: Date.now() };
  if (!admin) { delete o.adminKey; o.log = s.log.slice(-30); }
  return o;
}
// ---------- round helpers
const active = s => s.players.filter(p => p.active && !p.removed);
const activeTeams = s => { const a = new Set(active(s).map(p => p.id)); return s.teams.filter(t => a.has(t.p1) && a.has(t.p2)).map(t => [t.p1, t.p2]); };
const cur = s => s.rounds.find(r => r.status === 'playing');
const upc = s => s.rounds.find(r => r.status === 'upcoming');
// Best of 1 / 3 / 5: regular rounds use settings.bestOf, medal and finale games use settings.bestOfMedal.
const clampBest = v => [1, 3, 5].includes(+v) ? +v : 1;
const seriesLen = (s, medal) => clampBest(medal ? s.settings.bestOfMedal : s.settings.bestOf);
const bestOfOf = m => m.kind === 'cutthroat' ? 1 : clampBest(m.bestOf);
const winsNeeded = bo => Math.ceil(bo / 2);
function mkRound(s, type, res) {
  return { id: rid(), n: s.rounds.filter(r => r.status !== 'upcoming').length + 1, type, status: 'upcoming', createdAt: Date.now(), startedAt: null, notes: res.notes || [],
    sitting: res.sitting || [], matches: res.matches.map(m => ({ id: rid(), court: m.court, kind: m.kind, t1: m.t1, t2: m.t2, medal: m.medal || null, bestOf: m.kind === 'cutthroat' ? 1 : seriesLen(s, type === 'medal' || !!m.medal), s1: null, s2: null, scores: null, games: null, status: 'pending', capped: false, by: null, at: null })) };
}
const FORMATS = ['rotate', 'ladder', 'swiss'];
const fmtOf = s => FORMATS.includes(s.settings && s.settings.format) ? s.settings.format : 'rotate';
const resultsDriven = f => f === 'ladder' || f === 'swiss';
// Courts ordered top court first (the organizer's ladder order); courts not in the saved order go to the bottom, lowest number first.
function orderedCourts(s) {
  const have = new Set(s.courts);
  const ord = ((s.settings && s.settings.courtOrder) || []).map(Number).filter((c, i, a) => have.has(c) && a.indexOf(c) === i);
  return ord.concat(s.courts.filter(c => !ord.includes(c)).sort((a, b) => a - b));
}
// Signature of a round's results; a results-driven "up next" round is only valid for the results it was built from.
function roundSig(r) { return r ? r.id + ':' + r.matches.map(m => m.status === 'final' ? m.s1 + '-' + m.s2 : '_').join(',') : ''; }
function genRound(s, mode, fmtOverride) {
  if (mode === 'medal') {
    const res = S.medalMatches(s, s.medalFormat || 'individuals', s.courts.slice().sort((a, b) => a - b), new Set(active(s).map(p => p.id)));
    if (!res.matches.length) throw new Error(res.notes.join(' '));
    return mkRound(s, 'medal', res);
  }
  const format = mode === 'regular' ? (FORMATS.includes(fmtOverride) ? fmtOverride : fmtOf(s)) : null;
  const settings = Object.assign({}, s.settings, { format: format || 'rotate' });
  const ladderRounds = s.rounds.filter(r => r.type !== 'medal' && r.format === 'ladder' && (r.status === 'done' || r.status === 'playing'));
  const inherit = {}; s.players.forEach(p => { if (p.replacing) inherit[p.id] = p.replacing; });
  const res = S.generateRound({ players: active(s), teams: activeTeams(s), courts: format && format !== 'rotate' ? orderedCourts(s) : s.courts.slice(), settings, history: S.buildHistory(s), mode, standings: S.computeStandings(s), ladderRounds, inherit });
  if (!res.matches.length) throw new Error(res.notes.join(' ') || 'Not enough players or courts.');
  const r = mkRound(s, mode, res);
  if (format) r.format = format;
  if (resultsDriven(format)) { r.provisional = true; r.basis = roundSig(cur(s)); }
  return r;
}
function regenUpcoming(s) {
  if (s.ended) return;
  const u = upc(s);
  if (u && u.type === 'medal') return; // medal rounds stay as chosen
  if (u) s.rounds.splice(s.rounds.indexOf(u), 1);
  if (!cur(s) && !s.rounds.length) return; // not started yet
  if (s.nextMode === 'none') return;
  try { const r = genRound(s, s.nextMode || 'regular'); r.n = s.rounds.filter(x => x.status !== 'upcoming').length + 1; s.rounds.push(r); } catch (e) { s.lastNote = e.message; }
}
function upcomingStale(s, u) {
  const a = new Set(active(s).map(p => p.id));
  const courts = new Set(s.courts);
  return u.matches.some(m => [...m.t1, ...m.t2].some(id => !a.has(id)) || !courts.has(m.court)) || active(s).some(p => !u.sitting.includes(p.id) && !u.matches.some(m => [...m.t1, ...m.t2].includes(p.id)));
}
function validScore(s, a, b, capped) {
  const { gameTo, winBy } = s.settings;
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 99 || b > 99) return 'Scores must be whole numbers.';
  if (a === b) return 'A game cannot end tied.';
  if (capped) return null;
  const hi = Math.max(a, b), lo = Math.min(a, b);
  if (hi < gameTo) return `Games go to ${gameTo}. If time ran out, tick "Time cap".`;
  if (hi - lo < winBy) return `Must win by ${winBy}.`;
  if (hi > gameTo && hi - lo !== winBy) return `Past ${gameTo}, the winner should be ahead by exactly ${winBy}.`;
  return null;
}
function findMatch(s, mid) { for (const r of s.rounds) for (const m of r.matches) if (m.id === mid) return { r, m }; return {}; }
// A series is entered game by game: a.games = [[a, b, capped?], ...]. Games are checked in order; the match is final
// (s1/s2 = games won) only once one side has the games it needs. Until then it stays pending and nothing is counted.
function scoreSeries(s, r, m, a, isAdmin) {
  const bo = bestOfOf(m), need = winsNeeded(bo);
  if (!Array.isArray(a.games)) throw new Error('This is a best-of-' + bo + ' match. Enter each game of the series.');
  if (a.games.length > bo) throw new Error('A best-of-' + bo + ' match has at most ' + bo + ' games.');
  const gs = a.games.map(g => [parseInt(g[0], 10), parseInt(g[1], 10), g[2] ? 1 : 0]);
  let w1 = 0, w2 = 0;
  gs.forEach((g, i) => {
    if (w1 >= need || w2 >= need) throw new Error('The series was already decided before game ' + (i + 1) + '.');
    const err = validScore(s, g[0], g[1], !!g[2] || (isAdmin && a.force));
    if (err) throw new Error('Game ' + (i + 1) + ': ' + err);
    g[0] > g[1] ? w1++ : w2++;
  });
  const same = Array.isArray(m.games) && m.games.length === gs.length && m.games.every((g, i) => g[0] === gs[i][0] && g[1] === gs[i][1]);
  if (!isAdmin && m.status === 'final' && a.baseAt !== m.at && !same) throw Object.assign(new Error('A score was already entered: ' + m.s1 + '-' + m.s2 + ' in games. Replace it?'), { code: 409, current: m });
  const who = String(a.by == null ? '' : a.by).replace(/[<>]/g, '').trim().slice(0, 40) || (isAdmin ? 'Organizer' : 'Player');
  if (!gs.length) { m.games = null; m.s1 = m.s2 = null; m.status = 'pending'; m.by = null; m.at = null; m.capped = false; return false; }
  m.games = gs; m.capped = gs.some(g => g[2]);
  const decided = w1 >= need || w2 >= need;
  s.log = s.log || [];
  if (!decided) {
    m.s1 = m.s2 = null; m.status = 'pending'; m.by = who; m.at = null;
    s.log.push({ at: Date.now(), msg: 'Court ' + m.court + ': game ' + gs.length + ' ' + gs[gs.length - 1][0] + '-' + gs[gs.length - 1][1] + ' entered by ' + who + ' (series ' + w1 + '-' + w2 + ')' });
    return false;
  }
  m.s1 = w1; m.s2 = w2; m.status = 'final'; m.by = who; m.at = Date.now();
  s.log.push({ at: Date.now(), msg: 'Court ' + m.court + ': series ' + w1 + '-' + w2 + ' (' + gs.map(g => g[0] + '-' + g[1]).join(', ') + ') entered by ' + who });
  return true;
}
// Future rounds only: an up-next round that has not started takes the new length; the round on court and finished rounds do not.
function applyBestOfToUpcoming(s) {
  const u = upc(s); if (!u) return;
  u.matches.forEach(m => { if (m.status === 'pending' && !(m.games && m.games.length)) m.bestOf = m.kind === 'cutthroat' ? 1 : seriesLen(s, u.type === 'medal' || !!m.medal); });
}
// a match counts as scored once it is final or has at least one series game saved
const hasScore = m => m.status === 'final' || !!(m.games && m.games.length);
function roundComplete(r) { return !!(r && r.matches.length && r.matches.every(m => m.status === 'final' || m.status === 'skipped')); }
// Ladder / by-record: rebuild "up next" once every score in the current round is in (and again if a score is fixed).
function refreshProvisional(s) {
  const u = upc(s), c = cur(s);
  if (u && u.provisional && roundComplete(c) && u.basis !== roundSig(c) && !u.edited) regenUpcoming(s);
}
function maybeAutoAdvance(s) {
  if (s.ended) return;
  const c = cur(s);
  if (s.settings.autoAdvance && c && c.matches.every(m => m.status === 'final')) advance(s, false);
}
function isUnplayedRound(r) {
  return !r || !r.matches || !r.matches.some(m => m.status === 'final');
}
function dropUnplayedRounds(s) {
  const kept = [], dropped = [];
  for (const r of s.rounds) (isUnplayedRound(r) ? dropped : kept).push(r);
  kept.forEach(r => {
    r.matches.forEach(m => { if (m.status === 'pending') m.status = 'skipped'; });
    r.status = 'done';
  });
  s.rounds = kept;
  return dropped;
}
function endSession(s) {
  if (s.ended) return;
  s.endedRestore = { rounds: JSON.parse(JSON.stringify(s.rounds)), nextMode: s.nextMode || 'regular' };
  const dropped = dropUnplayedRounds(s);
  s.ended = true;
  s.endedAt = Date.now();
  s.nextMode = 'none';
  s.log = s.log || [];
  s.log.push({ at: Date.now(), msg: dropped.length ? ('Session ended. Removed ' + dropped.length + ' unplayed round' + (dropped.length === 1 ? '' : 's') + '.') : 'Session ended.' });
}
function reopenSession(s) {
  if (!s.ended) return;
  if (s.endedRestore && Array.isArray(s.endedRestore.rounds)) {
    s.rounds = s.endedRestore.rounds;
    s.nextMode = s.endedRestore.nextMode || 'regular';
  } else {
    s.nextMode = 'regular';
  }
  s.ended = false;
  s.endedAt = null;
  delete s.endedRestore;
  s.log = s.log || [];
  s.log.push({ at: Date.now(), msg: 'Session reopened.' });
}
function advance(s, force) {
  const c = cur(s);
  if (c) {
    const open = c.matches.filter(m => m.status !== 'final');
    if (open.length && !force) throw new Error(`${open.length} game(s) still need a score. Use "Advance anyway" to skip them.`);
    open.forEach(m => m.status = 'skipped');
    c.status = 'done'; c.endedAt = Date.now();
  }
  let u = upc(s);
  if (u && u.type !== 'medal' && upcomingStale(s, u)) { s.rounds.splice(s.rounds.indexOf(u), 1); u = null; }
  if (u && u.type !== 'medal' && u.type !== s.nextMode && s.nextMode !== 'none') { s.rounds.splice(s.rounds.indexOf(u), 1); u = null; }
  if (u && u.type === 'regular' && (u.format || 'rotate') !== fmtOf(s)) { s.rounds.splice(s.rounds.indexOf(u), 1); u = null; }
  if (u && u.provisional && u.basis !== roundSig(c)) { s.rounds.splice(s.rounds.indexOf(u), 1); u = null; }
  if (!u) { u = genRound(s, s.nextMode === 'none' ? 'regular' : s.nextMode); s.rounds.push(u); }
  delete u.provisional; delete u.basis;
  u.status = 'playing'; u.startedAt = Date.now(); u.n = s.rounds.filter(r => r.status !== 'upcoming').length;
  if (u.type === 'medal') { s.nextMode = 'none'; return; }
  regenUpcoming(s);
}

function parseCourts(list) {
  return [...new Set((list || []).map(x => parseInt(x, 10)).filter(x => x > 0 && x < 1000))].sort((x, y) => x - y);
}
function courtChangePlan(s, newCourts) {
  const courts = parseCourts(Array.isArray(newCourts) ? newCourts : []);
  const c = cur(s);
  const plan = { courts, retiredInCurrent: [], currentHasScores: false, canRemap: false, remap: null, needsRebuild: false };
  if (!c) return plan;
  plan.currentHasScores = c.matches.some(hasScore);
  const used = [...new Set(c.matches.map(m => m.court))];
  const ns = new Set(courts);
  plan.retiredInCurrent = used.filter(x => !ns.has(x));
  const keptUsed = used.filter(x => ns.has(x));
  const added = courts.filter(x => !keptUsed.includes(x));
  if (plan.retiredInCurrent.length && added.length === plan.retiredInCurrent.length && c.matches.length === courts.length) {
    const remap = {};
    const ret = plan.retiredInCurrent.slice().sort((a, b) => a - b);
    const add = added.slice().sort((a, b) => a - b);
    ret.forEach((n, i) => { remap[n] = add[i]; });
    plan.canRemap = true;
    plan.remap = remap;
  } else if (!plan.currentHasScores && (plan.retiredInCurrent.length || c.matches.length !== courts.length)) {
    plan.needsRebuild = true;
  }
  return plan;
}
function rebuildPlayingRound(s) {
  const c = cur(s);
  if (!c) throw new Error('No current round to rebuild.');
  if (c.matches.some(hasScore)) throw new Error('Cannot rebuild a round that already has scores.');
  const idx = s.rounds.indexOf(c);
  const keep = { id: c.id, n: c.n, status: 'playing', startedAt: c.startedAt, createdAt: c.createdAt };
  s.rounds.splice(idx, 1);
  try {
    const r = genRound(s, c.type === 'bonus' ? 'bonus' : c.type === 'medal' ? 'medal' : 'regular', c.format);
    delete r.provisional; delete r.basis;
    r.id = keep.id; r.n = keep.n; r.status = 'playing'; r.startedAt = keep.startedAt || Date.now(); r.createdAt = keep.createdAt;
    s.rounds.splice(idx, 0, r);
  } catch (e) {
    s.rounds.splice(idx, 0, c);
    throw e;
  }
}
function applyCourtChange(s, list, reassignCurrent) {
  const plan = courtChangePlan(s, list);
  if ((cur(s) || s.rounds.some(r => r.status !== 'upcoming')) && !plan.courts.length) throw new Error('Keep at least one court while a session is in progress.');
  const before = orderedCourts(s);
  const gone = before.filter(x => !plan.courts.includes(x)), fresh = plan.courts.filter(x => !before.includes(x));
  if (s.settings.courtOrder && s.settings.courtOrder.length) {
    let ord = before.slice();
    if (gone.length === 1 && fresh.length === 1) ord = ord.map(x => x === gone[0] ? fresh[0] : x);
    s.settings.courtOrder = ord.filter(x => plan.courts.includes(x)).concat(plan.courts.filter(x => !ord.includes(x)));
  }
  s.courts = plan.courts;
  let msg = 'Courts set to ' + (plan.courts.length ? plan.courts.join(', ') : 'none') + '.';
  const c = cur(s);
  if (reassignCurrent && c && !plan.currentHasScores) {
    if (plan.canRemap && plan.remap) {
      c.matches.forEach(m => { if (plan.remap[m.court] != null) m.court = plan.remap[m.court]; });
      msg += ' Current round reassigned (' + Object.keys(plan.remap).map(k => k + '→' + plan.remap[k]).join(', ') + ').';
    } else {
      rebuildPlayingRound(s);
      msg += ' Current unplayed round was rebuilt for the new courts.';
    }
  } else if (c && plan.retiredInCurrent.length && plan.currentHasScores) {
    msg += ' Current round kept its courts because some games already have scores. New courts apply from the next round.';
  }
  s.log = s.log || [];
  s.log.push({ at: Date.now(), msg });
  regenUpcoming(s);
}
function matchIds(m) { return [...(m.t1 || []), ...(m.t2 || [])]; }
function replaceInRound(r, fromId, toId) {
  const sub = arr => { if (!arr) return; for (let i = 0; i < arr.length; i++) if (arr[i] === fromId) arr[i] = toId; };
  (r.matches || []).forEach(m => { sub(m.t1); sub(m.t2); });
  sub(r.sitting);
  r.sitting = (r.sitting || []).filter((id, i, a) => a.indexOf(id) === i && !(r.matches || []).some(m => matchIds(m).includes(id)));
}
function withdrawPlayerFromPlaying(s, r, pid) {
  r.sitting = (r.sitting || []).filter(id => id !== pid);
  const m = r.matches.find(x => matchIds(x).includes(pid) && x.status !== 'final');
  if (!m) return 'gone';
  const subId = r.sitting.find(id => {
    const pl = s.players.find(x => x.id === id);
    return pl && pl.active && !pl.removed;
  });
  if (subId) {
    for (const k of ['t1', 't2']) { const i = m[k].indexOf(pid); if (i >= 0) m[k][i] = subId; }
    r.sitting = r.sitting.filter(id => id !== subId);
    return 'subbed';
  }
  if (!r.matches.some(hasScore)) return 'rebuild';
  m.status = 'skipped';
  matchIds(m).filter(id => id !== pid).forEach(id => { if (!r.sitting.includes(id)) r.sitting.push(id); });
  for (const k of ['t1', 't2']) m[k] = m[k].filter(id => id !== pid);
  return 'skipped';
}
function leavePlayer(s, a, str) {
  const p = s.players.find(x => x.id === a.pid);
  if (!p || p.removed) throw new Error('Player not found');
  const from = parseInt(a.fromRound, 10);
  if (!Number.isInteger(from) || from < 1) throw new Error('Pick the first round they leave from.');
  const repIn = a.replacement && typeof a.replacement === 'object' ? a.replacement : null;
  const repName = repIn ? str(repIn.name) : '';
  if (repIn && !repName) throw new Error('Type a name for the replacement, or leave without a replacement.');
  if (repName) {
    if (s.players.some(x => !x.removed && x.name.toLowerCase() === repName.toLowerCase())) throw new Error('That name is already on the roster.');
    const replacement = { id: rid(), name: repName, g: ['M', 'F'].includes(repIn.g) ? repIn.g : '', active: true, removed: false, joinedAt: Date.now(), joinedFromRound: from, replacing: p.id };
    s.players.push(replacement);
    (s.teams || []).forEach(tm => { if (tm.p1 === p.id) tm.p1 = replacement.id; if (tm.p2 === p.id) tm.p2 = replacement.id; });
    for (const r of s.rounds) {
      if (r.n < from) continue;
      replaceInRound(r, p.id, replacement.id);
    }
    p.active = false;
    p.leftFromRound = from;
    p.replacedBy = replacement.id;
    s.log = s.log || [];
    s.log.push({ at: Date.now(), msg: p.name + ' left starting in round ' + from + '. ' + replacement.name + ' took their remaining assignments.' });
    regenUpcoming(s);
    return;
  }
  p.active = false;
  p.leftFromRound = from;
  p.replacedBy = null;
  const playing = cur(s);
  if (playing && playing.n >= from) {
    const did = withdrawPlayerFromPlaying(s, playing, p.id);
    if (did === 'rebuild') {
      try { rebuildPlayingRound(s); }
      catch (e) {
        const m = playing.matches.find(x => matchIds(x).includes(p.id) && x.status !== 'final');
        if (m) {
          m.status = 'skipped';
          matchIds(m).filter(id => id !== p.id).forEach(id => { if (!playing.sitting.includes(id)) playing.sitting.push(id); });
          for (const k of ['t1', 't2']) m[k] = m[k].filter(id => id !== p.id);
        }
        playing.sitting = (playing.sitting || []).filter(id => id !== p.id);
      }
    }
  }
  s.log = s.log || [];
  s.log.push({ at: Date.now(), msg: p.name + ' left starting in round ' + from + ' with no replacement.' });
  regenUpcoming(s);
}
// ---------- actions
const ADMIN = new Set(['addPlayers', 'updatePlayer', 'removePlayer', 'setTeam', 'unsetTeam', 'setCourts', 'settings', 'start', 'advance', 'regenUpcoming', 'setNextMode', 'medal', 'cancelMedal', 'clearScore', 'swap', 'startTimer', 'reset', 'deleteSession', 'undo', 'rename', 'setScoreAdmin', 'endSession', 'reopen', 'leavePlayer', 'setMatchBestOf']);
function act(s, a, isAdmin) {
  const t = a.type;
  if (ADMIN.has(t) && !isAdmin) throw Object.assign(new Error('Organizer link required for that.'), { code: 403 });
  if (s.ended && t !== 'reopen' && t !== 'deleteSession' && t !== 'undo' && t !== 'endSession') {
    throw new Error('This session has ended. Reopen it to make changes.');
  }
  const str = v => String(v == null ? '' : v).replace(/[<>]/g, '').trim().slice(0, 40);
  switch (t) {
    case 'endSession': endSession(s); break;
    case 'reopen': reopenSession(s); break;
    case 'addPlayers': {
      const list = Array.isArray(a.players) ? a.players : [];
      for (const p of list.slice(0, 200)) {
        const name = str(p.name); if (!name) continue;
        if (s.players.some(x => !x.removed && x.name.toLowerCase() === name.toLowerCase())) continue;
        s.players.push({ id: rid(), name, g: ['M', 'F'].includes(p.g) ? p.g : '', active: p.active !== false, removed: false, joinedAt: Date.now() });
      }
      regenUpcoming(s); break;
    }
    case 'updatePlayer': {
      const p = s.players.find(x => x.id === a.pid); if (!p) throw new Error('Player not found');
      if (a.name != null) { const n = str(a.name); if (n) p.name = n; }
      if (a.g != null) p.g = ['M', 'F'].includes(a.g) ? a.g : '';
      if (a.active != null) p.active = !!a.active;
      if (a.name == null || a.g != null || a.active != null) regenUpcoming(s);
      break;
    }
    case 'removePlayer': {
      const p = s.players.find(x => x.id === a.pid); if (!p) throw new Error('Player not found');
      const used = s.rounds.some(r => r.status !== 'upcoming' && r.matches.some(m => [...m.t1, ...m.t2].includes(p.id)));
      if (used) { p.removed = true; p.active = false; } else s.players.splice(s.players.indexOf(p), 1);
      s.teams = s.teams.filter(tm => tm.p1 !== p.id && tm.p2 !== p.id);
      regenUpcoming(s); break;
    }
    case 'setTeam': {
      if (!a.p1 || !a.p2 || a.p1 === a.p2) throw new Error('Pick two different players.');
      s.teams = s.teams.filter(tm => ![tm.p1, tm.p2].some(x => x === a.p1 || x === a.p2));
      s.teams.push({ id: rid(), p1: a.p1, p2: a.p2 }); regenUpcoming(s); break;
    }
    case 'unsetTeam': s.teams = s.teams.filter(tm => tm.id !== a.teamId); regenUpcoming(s); break;
    case 'setCourts': {
      applyCourtChange(s, a.courts || [], !!a.reassignCurrent);
      break;
    }
    case 'leavePlayer': {
      leavePlayer(s, a, str);
      break;
    }
    case 'settings': {
      const st = a.settings || {}; const o = s.settings;
      if ([11, 15, 21].includes(+st.gameTo) || (+st.gameTo >= 5 && +st.gameTo <= 50)) o.gameTo = +st.gameTo;
      if (+st.winBy >= 1 && +st.winBy <= 5) o.winBy = +st.winBy;
      if (st.timeCapMin != null) o.timeCapMin = Math.max(0, Math.min(120, +st.timeCapMin || 0));
      for (const k of ['autoAdvance', 'preferMixed', 'medalCounts', 'allowPlayerScores']) if (st[k] != null) o[k] = !!st[k];
      if (['auto', 'singles', 'off'].includes(st.smallCourt)) o.smallCourt = st.smallCourt;
      let regen = st.preferMixed != null || st.smallCourt != null;
      if (st.format != null) { if (!FORMATS.includes(st.format)) throw new Error('Unknown format.'); if (o.format !== st.format) { o.format = st.format; regen = true; } if (a.pickNext && s.nextMode !== 'regular') { s.nextMode = 'regular'; regen = true; } }
      if (st.rankBy != null) { if (!S.RANK_BY.includes(st.rankBy)) throw new Error('Unknown ranking.'); if ((o.rankBy || 'wins') !== st.rankBy) { o.rankBy = st.rankBy; regen = true; s.log = s.log || []; s.log.push({ at: Date.now(), msg: 'Ranking changed to ' + ({ wins: 'wins', points: 'total points', diff: 'point differential' })[st.rankBy] + '.' }); } }
      for (const k of ['bestOf', 'bestOfMedal']) if (st[k] != null) { if (![1, 3, 5].includes(+st[k])) throw new Error('Match length must be a single game, best of 3 or best of 5.'); if (o[k] !== +st[k]) { o[k] = +st[k]; applyBestOfToUpcoming(s); } }
      if (Array.isArray(st.courtOrder)) { const ord = st.courtOrder.map(x => parseInt(x, 10)).filter((x, i, a) => x > 0 && x < 1000 && a.indexOf(x) === i); if (JSON.stringify(ord) !== JSON.stringify(o.courtOrder || [])) { o.courtOrder = ord; if (resultsDriven(fmtOf(s))) regen = true; } }
      if (regen) regenUpcoming(s);
      break;
    }
    case 'rename': { const n = str(a.name); if (n) s.name = n; break; }
    case 'start': {
      if (cur(s)) throw new Error('Session already running.');
      if (!s.courts.length) throw new Error('Add at least one court number first.');
      if (active(s).length < 2) throw new Error('Check in at least 2 players first.');
      s.nextMode = 'regular'; advance(s, false); break;
    }
    case 'advance': advance(s, !!a.force); break;
    case 'regenUpcoming': { const u = upc(s); if (u) s.rounds.splice(s.rounds.indexOf(u), 1); if (s.nextMode === 'none') s.nextMode = 'regular'; regenUpcoming(s); if (!upc(s)) throw new Error(s.lastNote || 'Could not build a round.'); break; }
    case 'setNextMode': { if (!['regular', 'bonus'].includes(a.mode)) throw new Error('bad mode'); s.nextMode = a.mode; const u = upc(s); if (u) s.rounds.splice(s.rounds.indexOf(u), 1); regenUpcoming(s); break; }
    case 'medal': {
      s.medalFormat = ['individuals', 'mixed', 'teams'].includes(a.format) ? a.format : 'individuals';
      const r = genRound(s, 'medal');
      const u = upc(s); if (u) s.rounds.splice(s.rounds.indexOf(u), 1);
      s.rounds.push(r); break;
    }
    case 'cancelMedal': { const u = upc(s); if (u && u.type === 'medal') s.rounds.splice(s.rounds.indexOf(u), 1); s.nextMode = 'regular'; regenUpcoming(s); break; }
    case 'score': case 'setScoreAdmin': {
      const { r, m } = findMatch(s, a.matchId); if (!m) throw new Error('Game not found.');
      if (!isAdmin && !s.settings.allowPlayerScores) throw Object.assign(new Error('The organizer is entering scores for this session.'), { code: 403 });
      if (!isAdmin && r.status !== 'playing') throw new Error('Only games in the current round can be scored here. Ask the organizer to fix older games.');
      if (m.kind === 'cutthroat') {
        const sc = (a.scores || []).map(x => parseInt(x, 10));
        if (sc.length !== 3 || sc.some(x => !(x >= 0 && x < 100))) throw new Error('Enter all three scores.');
        if (!isAdmin && m.status === 'final' && a.baseAt !== m.at) throw Object.assign(new Error('Someone already entered this score.'), { code: 409, current: m });
        m.scores = sc; m.s1 = Math.max(...sc); m.s2 = 0;
      } else if (bestOfOf(m) > 1) {
        const done = scoreSeries(s, r, m, a, isAdmin);
        if (!done) break;
      } else {
        const s1 = parseInt(a.s1, 10), s2 = parseInt(a.s2, 10);
        const err = validScore(s, s1, s2, !!a.capped || isAdmin && a.force);
        if (err) throw new Error(err);
        if (!isAdmin && m.status === 'final' && a.baseAt !== m.at && !(m.s1 === s1 && m.s2 === s2)) throw Object.assign(new Error(`A score was already entered: ${m.s1}-${m.s2}. Replace it?`), { code: 409, current: m });
        m.s1 = s1; m.s2 = s2; m.capped = !!a.capped;
      }
      if (bestOfOf(m) > 1 && m.kind !== 'cutthroat') { if (r.status === 'playing') { refreshProvisional(s); maybeAutoAdvance(s); } break; }
      m.status = 'final'; m.by = str(a.by) || (isAdmin ? 'Organizer' : 'Player'); m.at = Date.now();
      s.log.push({ at: Date.now(), msg: `Court ${m.court}: ${m.kind === 'cutthroat' ? m.scores.join('-') : m.s1 + '-' + m.s2} entered by ${m.by}` });
      if (r.status === 'playing') { refreshProvisional(s); maybeAutoAdvance(s); }
      break;
    }
    case 'setMatchBestOf': {
      const { r, m } = findMatch(s, a.matchId); if (!m) throw new Error('Game not found.');
      if (![1, 3, 5].includes(+a.bestOf)) throw new Error('Pick a single game, best of 3 or best of 5.');
      if (m.kind === 'cutthroat') throw new Error('Cut-throat games are always a single game.');
      if (r.status === 'done' || m.status === 'final' || (m.games && m.games.length)) throw new Error('This match already has scores. Clear them first to change its length.');
      m.bestOf = +a.bestOf; break;
    }
    case 'clearScore': { const { r, m } = findMatch(s, a.matchId); if (!m) throw new Error('Game not found.'); m.s1 = m.s2 = null; m.scores = null; m.games = null; m.status = 'pending'; m.by = null; m.at = null; if (r.status === 'playing') refreshProvisional(s); break; }
    case 'swap': {
      // swap two players within a round (sub a sitter in, or move players between courts)
      const r = s.rounds.find(x => x.id === a.roundId); if (!r) throw new Error('Round not found.');
      const A = a.a, B = a.b; if (!A || !B || A === B) throw new Error('Pick two players.');
      const place = id => { for (const m of r.matches) for (const k of ['t1', 't2']) { const i = m[k].indexOf(id); if (i >= 0) return { m, k, i }; } const i = r.sitting.indexOf(id); return i >= 0 ? { sit: true, i } : null; };
      const pa = place(A), pb = place(B);
      if (!pa && !pb) throw new Error('Neither player is in this round.');
      const put = (p, id) => { if (p.sit) r.sitting[p.i] = id; else p.m[p.k][p.i] = id; };
      if (pa && pb) { put(pa, B); put(pb, A); }
      else if (pa) { put(pa, B); if (pa.sit) {} else r.sitting.push(A); r.sitting = r.sitting.filter((x, i, arr) => arr.indexOf(x) === i); }
      else { put(pb, A); r.sitting.push(B); r.sitting = r.sitting.filter((x, i, arr) => arr.indexOf(x) === i); }
      // a player brought in from outside (not checked in / not in round) should not remain sitting twice
      r.sitting = r.sitting.filter(id => !r.matches.some(m => [...m.t1, ...m.t2].includes(id)));
      r.matches.forEach(m => { if (m.status === 'final' && r.status === 'playing') {} });
      r.edited = true; break;
    }
    case 'startTimer': { const r = cur(s); if (r) r.startedAt = Date.now(); break; }
    case 'reset': { if (a.confirm !== 'RESET') throw new Error('Type RESET to confirm.'); s.rounds = []; s.log = []; s.nextMode = 'regular'; break; }
    default: throw new Error('Unknown action');
  }
}
function csv(s) {
  const nm = id => (s.players.find(p => p.id === id) || {}).name || '?';
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  const rows = [['round', 'type', 'court', 'kind', 'medal', 'team1', 'team2', 'score1', 'score2', 'status', 'capped', 'entered_by', 'entered_at', 'format', 'bestof', 'games']];
  for (const r of s.rounds) for (const m of r.matches) rows.push([r.n, r.type, m.court, m.kind, m.medal || '', m.t1.map(nm).join(' & '), m.t2.map(nm).join(' & '), m.kind === 'cutthroat' ? (m.scores || []).join('/') : (m.s1 ?? ''), m.kind === 'cutthroat' ? '' : (m.s2 ?? ''), r.status === 'upcoming' ? 'upcoming' : m.status, m.capped ? 'yes' : '', m.by || '', m.at ? new Date(m.at).toISOString() : '', r.format || '', bestOfOf(m) > 1 ? bestOfOf(m) : '', (m.games || []).map(g => g[0] + '-' + g[1] + (g[2] ? 'c' : '')).join('/')]);
  rows.push([]); rows.push(['standings_rank', 'player', 'gender', 'W', 'L', 'PF', 'PA', 'PD', 'games', 'sits']);
  S.computeStandings(s).forEach((x, i) => rows.push([i + 1, x.name, x.g, x.w, x.l, x.pf, x.pa, x.pd, x.gp, x.sits]));
  // Extra sections so an import can rebuild sitters, fixed teams, roster and settings.
  // Older exports stop after standings; importCsv accepts both shapes.
  const yn = v => v ? 'yes' : 'no';
  const stt = s.settings || {};
  rows.push([]);
  rows.push(['session', 'name', 'gameTo', 'winBy', 'timeCapMin', 'preferMixed', 'smallCourt', 'medalCounts', 'allowPlayerScores', 'nextMode', 'medalFormat', 'format', 'courtOrder', 'rankBy', 'bestOf', 'bestOfMedal']);
  rows.push(['session', s.name || '', stt.gameTo, stt.winBy, stt.timeCapMin, yn(stt.preferMixed), stt.smallCourt || 'auto', yn(stt.medalCounts), yn(stt.allowPlayerScores !== false), s.nextMode || '', s.medalFormat || '', fmtOf(s), (stt.courtOrder || []).join(' '), S.RANK_BY.includes(stt.rankBy) ? stt.rankBy : 'wins', clampBest(stt.bestOf), clampBest(stt.bestOfMedal)]);
  rows.push([]);
  rows.push(['team', 'player1', 'player2']);
  for (const t of s.teams || []) rows.push(['team', nm(t.p1), nm(t.p2)]);
  rows.push([]);
  rows.push(['sitting', 'round', 'type', 'status', 'players']);
  for (const r of s.rounds) rows.push(['sitting', r.n, r.type, r.status, (r.sitting || []).map(nm).join(' & ')]);
  rows.push([]);
  rows.push(['roster', 'player', 'gender', 'active']);
  for (const p of (s.players || []).filter(x => !x.removed)) rows.push(['roster', p.name, p.g || '', yn(p.active !== false)]);
  return rows.map(r => r.map(q).join(',')).join('\r\n');
}

function parseCsvText(text) {
  text = String(text == null ? '' : text);
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rows = [];
  let field = '', row = [], q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); field = ''; row = []; }
    else field += c;
  }
  if (q || field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}
const hdr = h => String(h == null ? '' : h).trim().toLowerCase().replace(/[\s-]+/g, '_');
const cell = (row, map, name, fallback) => {
  if (map[name] != null) return row[map[name]] == null ? '' : String(row[map[name]]).trim();
  if (fallback != null && map[fallback] != null) return row[map[fallback]] == null ? '' : String(row[map[fallback]]).trim();
  return '';
};
const isYes = v => /^(yes|y|true|1)$/i.test(String(v == null ? '' : v).trim());
const splitNames = s => String(s == null ? '' : s).split(/\s*(?:&|·)\s*/).map(x => x.replace(/[<>]/g, '').trim()).filter(Boolean);
function headerMap(row) {
  const m = {};
  row.forEach((h, i) => { const k = hdr(h); if (k && m[k] == null) m[k] = i; });
  return m;
}
const SECTION = {
  round: 'matches', type: 'matches',
  standings_rank: 'standings', standings: 'standings',
  session: 'session',
  team: 'teams',
  sitting: 'sitting',
  roster: 'roster'
};

function importCsv(text, opts) {
  const notes = [];
  let rows;
  try { rows = parseCsvText(text); }
  catch (e) { throw new Error('That file could not be read as a CSV.'); }
  const sections = { matches: [], standings: [], session: [], teams: [], sitting: [], roster: [] };
  let kind = null, map = null;
  const sectionOf = row => {
    const a = hdr(row[0]), b = hdr(row[1] || '');
    if (a === 'round' && (b === 'type' || b === 'court' || b === 'kind' || !String(row[1] || '').trim())) return 'matches';
    if (a === 'standings_rank' || a === 'standings' || (a === 'rank' && b === 'player')) return 'standings';
    if (a === 'session' && (b === 'name' || b === 'gameto' || b === 'game_to')) return 'session';
    if (a === 'team' && (b === 'player1' || b === 'player_1' || b === 'player')) return 'teams';
    if (a === 'sitting' && (b === 'round' || b === 'type' || b === 'players' || b === 'status')) return 'sitting';
    if (a === 'roster' && (b === 'player' || b === 'name' || b === 'gender')) return 'roster';
    return null;
  };
  for (const raw of rows) {
    const row = raw.map(x => (x == null ? '' : String(x)));
    if (row.every(x => !String(x).trim())) continue;
    const sec = sectionOf(row);
    if (sec) { kind = sec; map = headerMap(row); continue; }
    if (!kind) {
      if (!sections.matches.length && row.length >= 8 && /^\d+$/.test(String(row[0]).trim())) {
        kind = 'matches';
        map = headerMap(['round', 'type', 'court', 'kind', 'medal', 'team1', 'team2', 'score1', 'score2', 'status', 'capped', 'entered_by', 'entered_at']);
      } else continue;
    }
    if (kind && map) sections[kind].push({ row, map });
  }
  if (!sections.matches.length && !sections.standings.length && !sections.roster.length) {
    throw new Error('That file does not look like a results CSV from this app. Export one from the Data tab, then try again.');
  }

  const fallbackName = (opts && opts.name) ? String(opts.name).replace(/[<>]/g, '').replace(/\.csv$/i, '').trim().slice(0, 40) : '';
  const sessRow = sections.session[0];
  const sessName = sessRow ? (cell(sessRow.row, sessRow.map, 'name') || fallbackName) : fallbackName;
  const s = newSessionObj(rid(), null, sessName || 'Imported session', false);
  s.log = [];
  const idOf = {};
  const ensurePlayer = (name, g) => {
    const n = String(name || '').replace(/[<>]/g, '').trim().slice(0, 40);
    if (!n || n === '?' || /^(sitting|session|team|roster|round|standings_rank)$/i.test(n)) return null;
    const k = n.toLowerCase();
    if (idOf[k]) {
      const p = s.players.find(x => x.id === idOf[k]);
      if (p && !p.g && g) p.g = g;
      return idOf[k];
    }
    const p = { id: rid(), name: n, g: ['M', 'F'].includes(g) ? g : '', active: true, removed: false, joinedAt: Date.now() };
    s.players.push(p);
    idOf[k] = p.id;
    return p.id;
  };

  for (const { row, map: hm } of sections.roster) {
    const name = cell(row, hm, 'player') || cell(row, hm, 'name');
    const g = (cell(row, hm, 'gender') || cell(row, hm, 'g') || '').toUpperCase().slice(0, 1);
    const id = ensurePlayer(name, ['M', 'F'].includes(g) ? g : '');
    if (!id) continue;
    const act = cell(row, hm, 'active');
    if (act) s.players.find(p => p.id === id).active = isYes(act);
  }
  for (const { row, map: hm } of sections.standings) {
    const name = cell(row, hm, 'player') || cell(row, hm, 'name');
    const g = (cell(row, hm, 'gender') || cell(row, hm, 'g') || '').toUpperCase().slice(0, 1);
    ensurePlayer(name, ['M', 'F'].includes(g) ? g : '');
  }

  const roundsByKey = new Map();
  const courts = new Set();
  let skippedRows = 0;
  const isMatchHeader = map => map.round != null || map.team1 != null;
  for (const { row, map: hm } of sections.matches) {
    if (!isMatchHeader(hm)) { skippedRows++; continue; }
    const n = parseInt(cell(row, hm, 'round'), 10);
    if (!Number.isFinite(n) || n <= 0) { skippedRows++; continue; }
    const typeRaw = (cell(row, hm, 'type') || 'regular').toLowerCase();
    const type = typeRaw === 'bonus' || typeRaw === 'medal' ? typeRaw : 'regular';
    const key = n + ':' + type;
    if (!roundsByKey.has(key)) {
      roundsByKey.set(key, { id: rid(), n, type, status: 'done', createdAt: Date.now(), startedAt: null, notes: [], sitting: [], matches: [] });
      const fr = (cell(row, hm, 'format') || '').toLowerCase();
      if (type === 'regular' && FORMATS.includes(fr)) roundsByKey.get(key).format = fr;
    }
    const r = roundsByKey.get(key);
    let kind = (cell(row, hm, 'kind') || 'doubles').toLowerCase().replace(/[-_\s]/g, '');
    if (kind === 'cut-throat' || kind === 'cutthroat') kind = 'cutthroat';
    if (kind !== 'singles' && kind !== 'cutthroat') kind = 'doubles';
    const t1 = splitNames(cell(row, hm, 'team1')).map(nm0 => ensurePlayer(nm0)).filter(Boolean);
    const t2 = splitNames(cell(row, hm, 'team2')).map(nm0 => ensurePlayer(nm0)).filter(Boolean);
    if (kind === 'cutthroat') {
      if (t1.length + t2.length < 2) { skippedRows++; notes.push('Skipped a cut-throat game in round ' + n + ' (needed player names).'); continue; }
    } else if (kind === 'singles') {
      if (t1.length < 1 || t2.length < 1) { skippedRows++; notes.push('Skipped a singles game in round ' + n + ' (needed two players).'); continue; }
    } else if (t1.length < 1 || t2.length < 1) { skippedRows++; notes.push('Skipped a game in round ' + n + ' (needed team names).'); continue; }
    const court = parseInt(cell(row, hm, 'court'), 10);
    const courtN = (court > 0 && court < 1000) ? court : 0;
    if (courtN) courts.add(courtN);
    const medalRaw = cell(row, hm, 'medal').toLowerCase();
    const medal = medalRaw === 'gold' || medalRaw === 'bronze' ? medalRaw : null;
    const statusRaw = cell(row, hm, 'status').toLowerCase();
    let status = 'pending';
    if (statusRaw === 'upcoming') { r.status = 'upcoming'; status = 'pending'; }
    else if (statusRaw === 'skipped') status = 'skipped';
    else if (statusRaw === 'final' || statusRaw === 'done') status = 'final';
    else if (statusRaw === 'pending' || statusRaw === 'playing') status = 'pending';
    else if (cell(row, hm, 'score1') !== '' || cell(row, hm, 'score2') !== '') status = 'final';
    const capped = isYes(cell(row, hm, 'capped'));
    const by = cell(row, hm, 'entered_by').slice(0, 40);
    const atRaw = cell(row, hm, 'entered_at');
    let at = null;
    if (atRaw) { const d = Date.parse(atRaw); if (!Number.isNaN(d)) at = d; }
    const m = { id: rid(), court: courtN || '', kind, t1, t2: kind === 'cutthroat' ? [] : t2, medal, s1: null, s2: null, scores: null, status, capped: !!capped, by: by || null, at };
    if (kind === 'cutthroat') {
      m.t1 = t1.concat(t2);
      m.t2 = [];
      const sc = (cell(row, hm, 'score1') || '').split(/[\/|,]/).map(x => parseInt(x, 10));
      if (status === 'final') {
        if (sc.length >= 3 && sc.slice(0, 3).every(x => x >= 0 && x < 100)) {
          m.scores = sc.slice(0, 3); m.s1 = Math.max(...m.scores); m.s2 = 0;
        } else {
          m.status = 'pending';
          notes.push('Round ' + n + ' court ' + (courtN || '?') + ': cut-throat scores were not readable, left blank.');
        }
      }
    } else if (status === 'final') {
      const s1 = parseInt(cell(row, hm, 'score1'), 10), s2 = parseInt(cell(row, hm, 'score2'), 10);
      if (Number.isInteger(s1) && Number.isInteger(s2) && s1 >= 0 && s2 >= 0) { m.s1 = s1; m.s2 = s2; }
      else { m.status = 'pending'; notes.push('Round ' + n + ' court ' + (courtN || '?') + ': score was not readable, left blank.'); }
    }
    const bo = clampBest(cell(row, hm, 'bestof'));
    if (bo > 1 && kind !== 'cutthroat') {
      m.bestOf = bo;
      const gs = cell(row, hm, 'games').split('/').map(x => x.trim().match(/^(\d+)-(\d+)(c?)$/)).filter(Boolean).map(x => [+x[1], +x[2], x[3] ? 1 : 0]);
      if (gs.length) {
        m.games = gs; m.capped = gs.some(g => g[2]);
        const w1 = gs.filter(g => g[0] > g[1]).length, w2 = gs.length - w1, need = winsNeeded(bo);
        if (w1 >= need || w2 >= need) { m.s1 = w1; m.s2 = w2; m.status = m.status === 'skipped' ? 'skipped' : 'final'; } else { m.s1 = m.s2 = null; if (m.status === 'final') m.status = 'pending'; }
      }
    } else if (kind !== 'cutthroat') m.bestOf = 1;
    r.matches.push(m);
    if (m.status === 'final' && m.at) s.log.push({ at: m.at, msg: 'Court ' + m.court + ': ' + (m.kind === 'cutthroat' && m.scores ? m.scores.join('-') : (m.s1 + '-' + m.s2)) + ' entered by ' + (m.by || 'import') });
  }
  if (skippedRows) notes.push('Skipped ' + skippedRows + ' unreadable game row' + (skippedRows === 1 ? '' : 's') + '.');

  s.rounds = [...roundsByKey.values()].sort((a, b) => a.n - b.n || String(a.type).localeCompare(b.type));
  // Infer round status: a later round means earlier ones are done; pending leftovers become skipped.
  const lastIdx = s.rounds.length - 1;
  s.rounds.forEach((r, i) => {
    if (r.status === 'upcoming') return;
    const pending = r.matches.some(m => m.status === 'pending');
    if (i < lastIdx && s.rounds[i + 1].status !== 'upcoming' || (i < lastIdx && s.rounds.some((x, j) => j > i && x.status !== 'upcoming'))) {
      r.matches.forEach(m => { if (m.status === 'pending') m.status = 'skipped'; });
      r.status = 'done';
    } else if (pending) r.status = 'playing';
    else r.status = 'done';
  });
  // If the last non-upcoming has all scores and there is an upcoming, that's fine (done + upcoming).
  // If the last non-upcoming is all scored and no upcoming, leave it done (or playing — original may have been between rounds).
  const playing = s.rounds.filter(r => r.status === 'playing');
  if (playing.length > 1) {
    playing.slice(0, -1).forEach(r => { r.matches.forEach(m => { if (m.status === 'pending') m.status = 'skipped'; }); r.status = 'done'; });
  }

  if (sections.sitting.length) {
    const byN = new Map(s.rounds.map(r => [r.n + ':' + r.type, r]));
    const byNOnly = new Map();
    s.rounds.forEach(r => { if (!byNOnly.has(r.n)) byNOnly.set(r.n, r); });
    for (const { row, map: hm } of sections.sitting) {
      const n = parseInt(cell(row, hm, 'round'), 10);
      const typeRaw = (cell(row, hm, 'type') || '').toLowerCase();
      const r = (typeRaw && byN.get(n + ':' + typeRaw)) || byNOnly.get(n);
      if (!r) continue;
      r.sitting = splitNames(cell(row, hm, 'players') || cell(row, hm, 'names') || '').map(nm0 => ensurePlayer(nm0)).filter(Boolean);
      const st = cell(row, hm, 'status').toLowerCase();
      if (st === 'upcoming' || st === 'playing' || st === 'done') r.status = st;
    }
  } else if (s.rounds.length) {
    inferSitters(s, sections.standings, notes);
  }

  if (sections.teams.length) {
    for (const { row, map: hm } of sections.teams) {
      const a = ensurePlayer(cell(row, hm, 'player1') || splitNames(cell(row, hm, 'players'))[0]);
      const b = ensurePlayer(cell(row, hm, 'player2') || splitNames(cell(row, hm, 'players'))[1]);
      if (a && b && a !== b && !s.teams.some(t => (t.p1 === a && t.p2 === b) || (t.p1 === b && t.p2 === a))) s.teams.push({ id: rid(), p1: a, p2: b });
    }
  } else if (s.rounds.length) notes.push('Fixed teams were not in this CSV, so none were imported. You can add them again on the Players tab.');

  s.courts = [...courts].sort((a, b) => a - b);
  if (sessRow) {
    const hm = sessRow.map, row = sessRow.row;
    const num = (k, lo, hi, d) => { const v = parseInt(cell(row, hm, k), 10); return Number.isFinite(v) && v >= lo && v <= hi ? v : d; };
    const o = s.settings;
    o.gameTo = num('gameto', 5, 50, o.gameTo);
    o.winBy = num('winby', 1, 5, o.winBy);
    if (cell(row, hm, 'timecapmin') !== '') o.timeCapMin = num('timecapmin', 0, 120, o.timeCapMin);
    if (cell(row, hm, 'prefermixed')) o.preferMixed = isYes(cell(row, hm, 'prefermixed'));
    const sc = cell(row, hm, 'smallcourt');
    if (['auto', 'singles', 'off'].includes(sc)) o.smallCourt = sc;
    if (cell(row, hm, 'medalcounts')) o.medalCounts = isYes(cell(row, hm, 'medalcounts'));
    if (cell(row, hm, 'allowplayerscores')) o.allowPlayerScores = isYes(cell(row, hm, 'allowplayerscores'));
    const nm0 = cell(row, hm, 'nextmode');
    if (['regular', 'bonus', 'none'].includes(nm0)) s.nextMode = nm0;
    const fm = cell(row, hm, 'format').toLowerCase();
    if (FORMATS.includes(fm)) o.format = fm;
    if (cell(row, hm, 'bestof') !== '') o.bestOf = clampBest(cell(row, hm, 'bestof'));
    if (cell(row, hm, 'bestofmedal') !== '') o.bestOfMedal = clampBest(cell(row, hm, 'bestofmedal'));
    const rb = cell(row, hm, 'rankby').toLowerCase();
    if (S.RANK_BY.includes(rb)) o.rankBy = rb;
    const co = cell(row, hm, 'courtorder');
    if (co) o.courtOrder = co.split(/[^0-9]+/).map(x => parseInt(x, 10)).filter(x => x > 0 && x < 1000);
    const mf = cell(row, hm, 'medalformat');
    if (['individuals', 'mixed', 'teams'].includes(mf)) s.medalFormat = mf;
  } else {
    inferSettings(s, notes);
  }

  if (s.rounds.some(r => r.type === 'medal') && !s.medalFormat) s.medalFormat = 'individuals';
  const last = [...s.rounds].reverse().find(r => r.status !== 'upcoming');
  if (last && last.type === 'medal') s.nextMode = s.nextMode && s.nextMode !== 'regular' ? s.nextMode : 'none';
  s.log.sort((a, b) => a.at - b.at);
  if (s.log.length > 300) s.log = s.log.slice(-300);

  const unplayed = s.rounds.filter(isUnplayedRound);
  if (unplayed.length) {
    s.rounds = s.rounds.filter(r => !isUnplayedRound(r));
    notes.push('Left out ' + unplayed.length + ' unplayed round' + (unplayed.length === 1 ? '' : 's') + ' with no scores.');
  }
  s.rounds.forEach(r => {
    if (r.status === 'playing' && r.matches.every(m => m.status === 'final' || m.status === 'skipped')) r.status = 'done';
  });
  compareStandings(s, sections.standings, notes);
  if (!s.courts.length) notes.push('No court numbers were in the CSV. Add them on the Courts tab before starting a new round.');
  const games = s.rounds.reduce((n, r) => n + r.matches.length, 0);
  notes.unshift('Imported ' + s.players.length + ' player' + (s.players.length === 1 ? '' : 's') + ', ' + s.rounds.length + ' round' + (s.rounds.length === 1 ? '' : 's') + ' and ' + games + ' game' + (games === 1 ? '' : 's') + '.');
  s.importNotes = notes;
  return { session: s, notes };
}

function inferSitters(s, standings, notes) {
  const sitsWanted = new Map();
  for (const { row, map: hm } of standings) {
    const name = (cell(row, hm, 'player') || cell(row, hm, 'name') || '').trim().toLowerCase();
    const n = parseInt(cell(row, hm, 'sits'), 10);
    if (name && Number.isInteger(n) && n >= 0) sitsWanted.set(name, n);
  }
  const scored = s.rounds.filter(r => r.type !== 'medal' && r.status !== 'upcoming');
  const play = new Map();
  s.players.forEach(p => play.set(p.id, 0));
  for (const r of scored) for (const m of r.matches) for (const id of [...m.t1, ...m.t2]) play.set(id, (play.get(id) || 0) + 1);
  let ambiguous = 0;
  for (const r of scored) {
    const playing = new Set(r.matches.flatMap(m => [...m.t1, ...m.t2]));
    r.sitting = [];
    for (const p of s.players) {
      if (p.removed || playing.has(p.id)) continue;
      const name = p.name.toLowerCase();
      const wanted = sitsWanted.has(name) ? sitsWanted.get(name) : null;
      const nonPlay = scored.length - (play.get(p.id) || 0);
      if (wanted == null) { r.sitting.push(p.id); continue; } // assume present
      if (wanted >= nonPlay && nonPlay > 0) r.sitting.push(p.id);
      else if (wanted > 0 && nonPlay > wanted) {
        // Late-arrival bias: put absences first, sits on the later non-play rounds.
        const already = s.rounds.filter(x => x !== r && x.type !== 'medal' && x.status !== 'upcoming' && (x.sitting || []).includes(p.id)).length;
        const laterNonPlay = scored.filter(x => x.n > r.n && !(x.matches.some(m => [...m.t1, ...m.t2].includes(p.id)))).length;
        // Sit if we still need this many sits in this + later non-play rounds
        if (wanted - already > laterNonPlay) r.sitting.push(p.id);
        else ambiguous++;
      }
    }
  }
  notes.push('Sitters were not listed in this older CSV, so they were inferred from who was not on court and the sit counts in the standings.');
  if (ambiguous) notes.push('If someone left early rather than arrived late, a sit might be on the wrong round. You can fix that with Sub / swap players.');
}

function inferSettings(s, notes) {
  const finals = [];
  for (const r of s.rounds) for (const m of r.matches) if (m.status === 'final' && m.kind !== 'cutthroat' && !m.capped && Number.isInteger(m.s1) && Number.isInteger(m.s2)) finals.push(m);
  if (finals.length) {
    const his = finals.map(m => Math.max(m.s1, m.s2));
    const exact = {};
    for (const t of [11, 15, 21, 7, 9]) exact[t] = his.filter(h => h === t).length;
    let gameTo = [11, 15, 21, 7, 9].sort((a, b) => exact[b] - exact[a] || a - b)[0];
    if (!exact[gameTo]) {
      const near = {};
      for (const t of [11, 15, 21, 7, 9]) near[t] = his.filter(h => h >= t && h - t <= 8).length;
      gameTo = [11, 15, 21, 7, 9].sort((a, b) => near[b] - near[a] || a - b)[0];
      if (near[gameTo]) s.settings.gameTo = gameTo;
    } else s.settings.gameTo = gameTo;
    const tight = finals.some(m => Math.abs(m.s1 - m.s2) === 1 && Math.max(m.s1, m.s2) >= (s.settings.gameTo || 11));
    if (tight) s.settings.winBy = 1;
  }
  notes.push('Game settings (time cap, mixed preference, and similar) were not in this older CSV, so defaults were used' + (finals.length ? ' (game to ' + s.settings.gameTo + ', win by ' + s.settings.winBy + ' inferred from the scores)' : '') + '. You can change them on the Settings tab.');
}

function compareStandings(s, standings, notes) {
  if (!standings.length) return;
  const got = new Map(S.computeStandings(s).map(x => [x.name.toLowerCase(), x]));
  let mismatch = 0, missing = 0;
  for (const { row, map: hm } of standings) {
    const name = (cell(row, hm, 'player') || cell(row, hm, 'name') || '').trim();
    if (!name) continue;
    const g = got.get(name.toLowerCase());
    if (!g) { missing++; continue; }
    const num = k => { const v = parseInt(cell(row, hm, k), 10); return Number.isInteger(v) ? v : null; };
    const w = num('w'), l = num('l'), pf = num('pf'), pa = num('pa'), sits = num('sits'), gp = num('games') != null ? num('games') : num('gp');
    if ((w != null && w !== g.w) || (l != null && l !== g.l) || (pf != null && pf !== g.pf) || (pa != null && pa !== g.pa) || (sits != null && sits !== g.sits) || (gp != null && gp !== g.gp)) mismatch++;
  }
  if (mismatch) notes.push('Standings recomputed from the games differ from the standings printed in the CSV for ' + mismatch + ' player' + (mismatch === 1 ? '' : 's') + ' (often a missing sit or a medal-counts setting). The games themselves were imported; you can edit scores if something looks off.');
}

const api = { orderedCourts, roundSig, roundComplete, FORMATS, act, publicView, newSessionObj, csv, importCsv, parseCsvText, rid, endSession, reopenSession, parseCourts, courtChangePlan, leavePlayer };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PLEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
