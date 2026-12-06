'use strict';
// Pickleball Zero scheduler: pure functions, no I/O.

function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
function shuffle(arr, rng) { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const pk = (a, b) => a < b ? a + '|' + b : b + '|' + a;

// History from rounds that are done or playing (medal rounds excluded from sit fairness).
function buildHistory(session, upToRoundIndex) {
  const rounds = session.rounds.filter((r, i) => (upToRoundIndex == null || i < upToRoundIndex) && (r.status === 'done' || r.status === 'playing'));
  const h = { partners: new Map(), opps: new Map(), played: new Map(), sits: new Map(), eff: new Map(), small: new Map(), rounds: 0 };
  const inc = (m, k, v = 1) => m.set(k, (m.get(k) || 0) + v);
  const allIds = session.players.map(p => p.id);
  for (const r of rounds) {
    if (r.type === 'medal') continue;
    h.rounds++;
    const playing = new Set();
    for (const m of r.matches) {
      const ids = [...m.t1, ...m.t2];
      ids.forEach(id => { playing.add(id); inc(h.played, id); });
      if (m.kind === 'doubles') {
        inc(h.partners, pk(m.t1[0], m.t1[1])); inc(h.partners, pk(m.t2[0], m.t2[1]));
      } else inc(h.small, m.t1[0]), m.t1.slice(1).concat(m.t2).forEach(id => inc(h.small, id));
      for (const a of m.t1) for (const b of m.t2) inc(h.opps, pk(a, b));
      if (m.kind === 'cutthroat') for (let i = 0; i < m.t1.length; i++) for (let j = i + 1; j < m.t1.length; j++) inc(h.opps, pk(m.t1[i], m.t1[j]));
    }
    (r.sitting || []).forEach(id => inc(h.sits, id));
    // effective sits: any round not played (sat, absent, late) counts so late arrivals are not benched first
    for (const id of allIds) if (!playing.has(id)) inc(h.eff, id);
  }
  return h;
}

function genderOf(players, id) { const p = players.find(x => x.id === id); return p ? (p.g || '') : ''; }

function pairGenderCost(ga, gb) { if (!ga || !gb) return 0; return ga === gb ? 1 : 0; }

// standings rank map id -> {rank, score}
function rankPlayers(standings) { const m = new Map(); standings.forEach((s, i) => m.set(s.id, { rank: i + 1, s })); return m; }

/**
 * Generate one round.
 * opts: { players (active, with g), teams [[a,b]] (both active), courts [nums], settings, history, mode:'regular'|'bonus', standings (for bonus), seed }
 * returns { matches:[{court, kind, t1, t2}], sitting:[ids], notes:[] }
 */
function generateRound(opts) {
  const { players, courts, settings = {}, history, mode = 'regular' } = opts;
  const rng = mulberry32(opts.seed != null ? opts.seed : Math.floor(Math.random() * 2 ** 31));
  const preferMixed = settings.preferMixed !== false;
  const smallMode = settings.smallCourt || 'auto'; // auto | singles | off
  const ids = players.map(p => p.id);
  const idset = new Set(ids);
  const teams = (opts.teams || []).filter(t => idset.has(t[0]) && idset.has(t[1]));
  const inTeam = new Set(teams.flat());
  const indiv = ids.filter(id => !inTeam.has(id));
  const g = id => genderOf(players, id);
  const notes = [];
  const N = ids.length, C = courts.length;
  if (N < 2 || C < 1) return { matches: [], sitting: ids.slice(), notes: ['Need at least 2 checked-in players and 1 court.'] };

  let full = Math.min(C, Math.floor(N / 4));
  // fixed teams cannot exceed doubles pair slots
  let rem = N - 4 * full;
  let small = 0;
  if (full < C && smallMode !== 'off') {
    if (rem >= 3 && smallMode === 'auto') small = 3; else if (rem >= 2) small = 2;
  }
  if (small > indiv.length) small = indiv.length >= 2 ? (indiv.length >= 3 && smallMode === 'auto' ? 3 : 2) : 0;
  if (small > rem) small = 0;
  const S = N - 4 * full - small;
  const eff = id => history.eff.get(id) || 0;
  const played = id => history.played.get(id) || 0;
  if (mode === 'regular' && (settings.format === 'ladder' || settings.format === 'swiss')) {
    const res = structuredRound({ opts, ids, teams, indiv, g, eff, rng, preferMixed, full, small, S, courts, history, notes });
    if (res) return res;
  }
  const rankMap = opts.standings ? rankPlayers(opts.standings) : null;
  const rk = id => rankMap && rankMap.get(id) ? rankMap.get(id).rank : 999;

  const unitsAll = teams.map(t => ({ ids: t.slice(), team: true })).concat(indiv.map(id => ({ ids: [id], team: false })));
  const unitEff = u => Math.min(...u.ids.map(eff));

  let best = null;
  const iters = opts.iterations || (N > 24 ? 160 : 260);
  const deadline = Date.now() + (opts.budgetMs || 600);
  for (let it = 0; it < iters; it++) {
    if (best && Date.now() > deadline) break;
    // ---- choose sitters
    const pickS = chooseSitters(unitsAll, S, unitEff, g, preferMixed, rng);
    if (!pickS) continue;
    const { sit, chosen } = pickS;
    let restUnits = unitsAll.filter(u => !chosen.has(u));
    let restTeams = restUnits.filter(u => u.team).map(u => u.ids);
    let restInd = restUnits.filter(u => !u.team).map(u => u.ids[0]);
    // ---- small court players
    let smallIds = [];
    if (small) {
      if (restInd.length < small) continue;
      const cand = shuffle(restInd, rng).sort((a, b) => (history.small.get(a) || 0) - (history.small.get(b) || 0));
      smallIds = cand.slice(0, small);
      restInd = restInd.filter(id => !smallIds.includes(id));
    }
    if (restTeams.length * 2 + restInd.length !== 4 * full) continue;
    if (restTeams.length > 2 * full) continue;
    // ---- pairing
    let pairs;
    if (mode === 'bonus') pairs = bonusPairs(restInd, restTeams, g, rk, preferMixed);
    else pairs = rotatePairs(restInd, g, rng, preferMixed, history).concat(restTeams.map(t => t.slice()));
    let matches = mode === 'bonus' ? bonusMatches(pairs, rk) : matchPairs(pairs, rng, history, g);
    if (mode !== 'bonus') { const imp = improve(matches, history, g, preferMixed, new Set(restTeams.flat())); matches = imp; }
    const cost = totalCost(matches, history, g, preferMixed) + sit.reduce((a, id) => a + eff(id) * 1000, 0) + smallIds.reduce((a, id) => a + (history.small.get(id) || 0) * 4, 0);
    if (!best || cost < best.cost) best = { cost, matches, sit, smallIds };
    if (mode === 'bonus' && it > 30) break;
  }
  if (!best) {
    // fallback: treat everyone as individuals
    if (teams.length) { notes.push('Fixed teams split this round to make the numbers work.'); return generateRound({ ...opts, teams: [] , seed: (opts.seed||1)+7}); }
    return { matches: [], sitting: ids.slice(), notes: ['Could not build a round.'] };
  }
  const out = [];
  const cs = courts.slice();
  best.matches.forEach((m, i) => out.push({ court: cs[i], kind: 'doubles', t1: m[0], t2: m[1] }));
  if (best.smallIds.length === 2) out.push({ court: cs[best.matches.length], kind: 'singles', t1: [best.smallIds[0]], t2: [best.smallIds[1]] });
  if (best.smallIds.length === 3) out.push({ court: cs[best.matches.length], kind: 'cutthroat', t1: best.smallIds.slice(), t2: [] });
  return { matches: out, sitting: best.sit, notes, cost: best.cost };
}

// ---- sitter choice shared by every format: fewest effective sits first, fixed teams sit as a unit.
function chooseSitters(unitsAll, S, unitEff, g, preferMixed, rng) {
  const sit = []; let need = S; const chosen = new Set();
  const order = shuffle(unitsAll, rng);
  let guard = 0;
  while (need > 0 && guard++ < 200) {
    const cands = order.filter(u => !chosen.has(u) && u.ids.length <= need);
    if (!cands.length) break;
    const v = Math.min(...cands.map(unitEff));
    let tier = cands.filter(u => unitEff(u) === v);
    const remInd = order.filter(u => !chosen.has(u) && !u.team).map(u => u.ids[0]);
    const surplus = remInd.filter(id => g(id) === 'M').length - remInd.filter(id => g(id) === 'F').length;
    if (preferMixed && surplus !== 0 && rng() < 0.92) {
      const want = surplus > 0 ? 'M' : 'F';
      const pref = tier.filter(u => !u.team && g(u.ids[0]) === want);
      if (pref.length) tier = pref;
    }
    if (tier.some(u => !u.team) && tier.some(u => u.team) && rng() < 0.7) tier = tier.filter(u => !u.team);
    const pick = tier[Math.floor(rng() * tier.length)];
    chosen.add(pick); sit.push(...pick.ids); need -= pick.ids.length;
  }
  if (need > 0) return null;
  return { sit, chosen };
}

// ---- structured formats (court ladder, record-based). courts arrive ordered top court first.
// Split a group of 4 into two pairs; fixed teams stay together; cost avoids repeat/last partners and same-gender pairs.
function bestSplit(group, h, g, preferMixed, teamOf, extra) {
  if (group.length !== 4) return null;
  const [a, b, c, d] = group;
  const opts = [[[a, b], [c, d]], [[a, c], [b, d]], [[a, d], [b, c]]];
  let best = null;
  for (const [p, q] of opts) {
    const broken = [p, q].some(t => (teamOf.has(t[0]) && teamOf.get(t[0]) !== t[1]) || (teamOf.has(t[1]) && teamOf.get(t[1]) !== t[0]));
    if (broken) continue;
    const c0 = pcost(p[0], p[1], h, g, preferMixed) + pcost(q[0], q[1], h, g, preferMixed) + ocost(p, q, h, g) + (extra ? extra(p, q) : 0);
    if (!best || c0 < best.cost) best = { cost: c0, m: [p, q] };
  }
  return best;
}
// Chunk ordered units (individuals or fixed teams) into `full` doubles groups of 4 plus `small` leftovers.
function chunkUnits(units, full, small) {
  const groups = []; let cur = [], deferred = [];
  const flush = () => { groups.push(cur); cur = []; };
  const queue = units.slice();
  const rest = [];
  while (queue.length || deferred.length) {
    if (groups.length >= full) { rest.push(...deferred, ...queue); break; }
    let u = null;
    const di = deferred.findIndex(x => cur.length + x.ids.length <= 4);
    if (di >= 0) u = deferred.splice(di, 1)[0];
    else if (queue.length) u = queue.shift();
    else { u = deferred.shift(); }
    if (cur.length + u.ids.length > 4) { deferred.push(u); if (!queue.length && deferred.every(x => cur.length + x.ids.length > 4)) { flush(); } continue; }
    cur.push(u);
    if (cur.reduce((n, x) => n + x.ids.length, 0) === 4) { flush(); }
  }
  if (cur.length && groups.length < full) groups.push(cur);
  // small court can only take individuals: swap a team down there for two individuals from the lowest doubles group
  for (let guard = 0; guard < 6 && rest.some(u => u.team); guard++) {
    const t = rest.find(u => u.team);
    let gi = -1;
    for (let k = groups.length - 1; k >= 0; k--) if (groups[k].filter(u => !u.team).length >= 2) { gi = k; break; }
    if (gi < 0) return null;
    const inds = groups[gi].filter(u => !u.team).slice(-2);
    groups[gi] = groups[gi].filter(u => !inds.includes(u)).concat([t]);
    rest.splice(rest.indexOf(t), 1, ...inds);
  }
  if (groups.length !== full || groups.some(gr => gr.reduce((n, x) => n + x.ids.length, 0) !== 4)) return null;
  const restIds = rest.flatMap(u => u.ids);
  if (restIds.length !== small) return null;
  return { groups: groups.map(gr => gr.flatMap(u => u.ids)), smallIds: restIds };
}
// Ladder placement: players who just played go to the court they earned (overflow takes the nearest open court);
// everyone else (back from a sit, new, or off the small court) fills the open spots nearest their last court.
// A fixed team coming back needs two seats on one court, so each court is tried and the least-disruptive one wins.
function placeLadder(units, keyOf, full, small, rankOf, jit, teamsFirst) {
  const nat = units.filter(u => u.ids.every(id => keyOf(id).natural)), flo0 = units.filter(u => !nat.includes(u));
  const uk = u => { const ks = u.ids.map(keyOf); return { pos: Math.min(...ks.map(k => k.pos)), tag: Math.min(...ks.map(k => k.tag)) }; };
  const cmp = (a, b) => { const x = uk(a), y = uk(b); return x.pos - y.pos || x.tag - y.tag || Math.min(...a.ids.map(rankOf)) - Math.min(...b.ids.map(rankOf)) || jit.get(a) - jit.get(b); };
  const natSorted = nat.slice().sort((a, b) => (b.ids.length - a.ids.length) || cmp(a, b)); // teams first: individuals are the ones who can slide
  const floTeams = teamsFirst ? flo0.filter(x => x.team) : [];
  const attempt = pre => {
    const cap = Array.from({ length: full }, () => 4);
    const groups = Array.from({ length: full }, () => []);
    const smallArr = [];
    let disp = 0;
    const put = (u, gi) => { groups[gi].push(...u.ids); cap[gi] -= u.ids.length; disp += u.ids.length * Math.pow(Math.abs(gi - Math.min(uk(u).pos, full - 1)), 2) * (u.ids.every(id => keyOf(id).natural) ? 10 : 1); };
    for (const [u, gi] of pre) { if (cap[gi] < 2) return null; put(u, gi); }
    const left = [];
    for (const u of natSorted) { const gi = Math.min(uk(u).pos, full - 1); if (cap[gi] >= u.ids.length) put(u, gi); else left.push(u); }
    const flo = flo0.filter(u => !pre.some(p => p[0] === u));
    const rest = left.concat(flo).sort((a, b) => (b.ids.length - a.ids.length) || cmp(a, b));
    for (const u of rest) {
      const want = Math.min(uk(u).pos, full - 1);
      let gi = -1;
      for (let d = 0; d < full && gi < 0; d++) for (const c of [want + d, want - d]) if (gi < 0 && c >= 0 && c < full && cap[c] >= u.ids.length) gi = c;
      if (gi >= 0) put(u, gi);
      else if (!u.team && smallArr.length < small) { smallArr.push(u.ids[0]); disp += u.ids.every(id => keyOf(id).natural) ? 10 : 1; }
      else return null;
    }
    if (cap.some(c => c !== 0) || smallArr.length !== small) return null;
    return { groups, smallIds: smallArr, disp };
  };
  let best = attempt([]);
  if (floTeams.length && floTeams.length <= 3) {
    const combos = [[]];
    for (const t of floTeams) { const next = []; for (const c of combos) for (let gi = 0; gi < full; gi++) next.push(c.concat([[t, gi]])); combos.splice(0, combos.length, ...next); }
    for (const c of combos) { const r = attempt(c); if (r && (!best || r.disp < best.disp)) best = r; }
  }
  return best;
}
// A ladder round's matches are stored top court first, so position = order in the round (court numbers can change later).
function sortedDoubles(r) { return r.matches.filter(m => m.kind === 'doubles'); }
// Ladder position for each player: winners move up one court, losers down one; top winners and bottom losers stay.
// Players with no ladder game yet (or back from a sit) are placed by their last court, else by standings.
function ladderKeys(ids, ladderRounds, courts, rankOf, inherit) {
  const keys = new Map();
  const rounds = ladderRounds.slice().reverse();
  for (const id0 of ids) {
    let k = null;
    const who = [id0]; if (inherit && inherit[id0]) who.push(inherit[id0]); // a replacement takes over the leaver's ladder spot
    for (const id of who) { if (k) break;
    for (const r of rounds) {
      const ds = sortedDoubles(r), P = ds.length;
      const m = r.matches.find(x => [...x.t1, ...x.t2].includes(id));
      if (!m) continue;
      const back = r !== rounds[0] ? 0.4 : 0; // returning from a sit: slot in behind players who just played into this court
      if (m.kind === 'doubles') {
        const i = ds.indexOf(m);
        if (m.status === 'final' && m.s1 !== m.s2) {
          const won = m.t1.includes(id) ? m.s1 > m.s2 : m.s2 > m.s1;
          k = won ? { pos: Math.max(i - 1, 0), tag: (i === 0 ? 0 : 0.1) + back } : { pos: Math.min(i + 1, P - 1), tag: (i === P - 1 ? 0.3 : 0.2) + back };
          if (!back) k.natural = true;
        } else k = { pos: i, tag: 0.25 + back };
      } else {
        k = { pos: Math.max(P - 1, 0), tag: 0.35 + back };
      }
      break;
    } }
    if (!k) k = { pos: Math.floor(rankOf(id0) / 4), tag: 0.45 };
    keys.set(id0, k);
  }
  return keys;
}
function structuredRound(c) {
  const { opts, ids, teams, indiv, g, eff, rng, preferMixed, full, small, S, courts, history, notes } = c;
  const fmt = opts.settings.format;
  const st = opts.standings || [];
  const rankMap = new Map(st.map((x, i) => [x.id, i]));
  const rankOf = id => rankMap.has(id) ? rankMap.get(id) : st.length;
  const anyGames = st.some(x => x.gp > 0);
  const by = (opts.settings && opts.settings.rankBy) || 'wins';
  const recMap = new Map(st.map(x => [x.id, x]));
  // a player's record as one number: win % (wins), points scored (points) or point differential (diff)
  const recVal = id => { const x = recMap.get(id); if (!x) return 0; return by === 'points' ? x.pf : by === 'diff' ? x.pd : (x.w + x.l ? x.w / (x.w + x.l) : 0.5) + x.w * 0.001; };
  const ladderRounds = (opts.ladderRounds || []).filter(r => r.matches && r.matches.length);
  if (fmt === 'ladder' && !ladderRounds.length && !anyGames) return null; // first round: random draw, courts in ladder order
  if (fmt === 'swiss' && !anyGames) return null;
  const teamOf = new Map(); teams.forEach(t => { teamOf.set(t[0], t[1]); teamOf.set(t[1], t[0]); });
  const unitsAll = teams.map(t => ({ ids: t.slice(), team: true })).concat(indiv.map(id => ({ ids: [id], team: false })));
  const unitEff = u => Math.min(...u.ids.map(eff));
  let best = null;
  const tries = fmt === 'swiss' ? 60 : 40;
  const keys = fmt === 'ladder' ? ladderKeys(ids, ladderRounds, courts, rankOf, opts.inherit) : null;
  const lastPartner = new Map();
  if (fmt === 'ladder' && ladderRounds.length) for (const m of ladderRounds[ladderRounds.length - 1].matches) if (m.kind === 'doubles') { lastPartner.set(m.t1[0], m.t1[1]); lastPartner.set(m.t1[1], m.t1[0]); lastPartner.set(m.t2[0], m.t2[1]); lastPartner.set(m.t2[1], m.t2[0]); }
  for (let it = 0; it < tries; it++) {
    const pickS = chooseSitters(unitsAll, S, unitEff, g, preferMixed, rng);
    if (!pickS) continue;
    const { sit, chosen } = pickS;
    const live = unitsAll.filter(u => !chosen.has(u));
    const jit = new Map(live.map(u => [u, rng()]));
    let ordered;
    if (fmt === 'ladder') {
      const uk = u => { const ks = u.ids.map(id => keys.get(id)); return { pos: Math.min(...ks.map(k => k.pos)), tag: Math.min(...ks.map(k => k.tag)) }; };
      ordered = live.slice().sort((a, b) => { const x = uk(a), y = uk(b); return x.pos - y.pos || x.tag - y.tag || Math.min(...a.ids.map(rankOf)) - Math.min(...b.ids.map(rankOf)) || jit.get(a) - jit.get(b); });
    } else {
      // record-based: order by the record that "Rank by" uses; equal records are shuffled so repeat opponents can be avoided
      const ur = u => u.ids.reduce((n, id) => n + recVal(id), 0) / u.ids.length;
      ordered = live.slice().sort((a, b) => ur(b) - ur(a) || jit.get(a) - jit.get(b));
    }
    let ch = fmt === 'ladder' ? placeLadder(live, id => keys.get(id), full, small, rankOf, jit, true) : null, rough = ch ? ch.disp * 15 : 0;
    if (!ch) { ch = chunkUnits(ordered, full, small); if (fmt === 'ladder') rough = 600; }
    if (!ch) continue;
    let groups = ch.groups;
    const sumRec = t => t.reduce((n, id) => n + recVal(id), 0);
    const spread = by === 'wins' ? 20 : by === 'points' ? 0.5 : 2;
    const extra = fmt === 'swiss' ? (p, q) => spread * Math.abs(sumRec(p) - sumRec(q)) : fmt === 'ladder' ? (p, q) => [p, q].reduce((n, t) => n + (lastPartner.get(t[0]) === t[1] && teamOf.get(t[0]) !== t[1] ? 400 : 0), 0) : null;
    let splits = groups.map(gr => bestSplit(gr, history, g, preferMixed, teamOf, extra));
    if (splits.some(x => !x)) continue;
    // cross-court touch-up: move an individual one court when that removes a repeat partner (ladder) or repeat pairing (record)
    const W = fmt === 'ladder' ? 150 : 30;
    const home = new Map(); groups.forEach((gr, gi) => gr.forEach(id => home.set(id, gi)));
    const pos = (gr, gi) => gr.reduce((n, id) => n + W * Math.abs(gi - home.get(id)), 0);
    for (let pass = 0; pass < (fmt === 'ladder' ? 0 : 3); pass++) {
      let changed = false;
      for (let gi = 0; gi + 1 < groups.length; gi++) {
        for (const a of groups[gi].slice()) for (const b of groups[gi + 1].slice()) {
          if (home.get(a) !== gi || home.get(b) !== gi + 1 || teamOf.has(a) || teamOf.has(b) || !groups[gi].includes(a) || !groups[gi + 1].includes(b)) continue;
          const before = splits[gi].cost + splits[gi + 1].cost + pos(groups[gi], gi) + pos(groups[gi + 1], gi + 1);
          const g1 = groups[gi].map(x => x === a ? b : x), g2 = groups[gi + 1].map(x => x === b ? a : x);
          const s1 = bestSplit(g1, history, g, preferMixed, teamOf, extra), s2 = bestSplit(g2, history, g, preferMixed, teamOf, extra);
          if (!s1 || !s2) continue;
          if (s1.cost + s2.cost + pos(g1, gi) + pos(g2, gi + 1) < before - 1e-9) { groups[gi] = g1; groups[gi + 1] = g2; splits[gi] = s1; splits[gi + 1] = s2; changed = true; }
        }
      }
      if (!changed) break;
    }
    let cost = rough + splits.reduce((n, x) => n + x.cost, 0) + groups.reduce((n, gr, gi) => n + pos(gr, gi), 0) + sit.reduce((a, id) => a + eff(id) * 1000, 0);
    if (!best || cost < best.cost) best = { cost, groups, splits, sit, smallIds: ch.smallIds };
    if (fmt === 'ladder' && it > 12 && best && best.cost < 1000 * S + 100) break;
  }
  if (!best) return null;
  const out = [];
  best.splits.forEach((x, i) => out.push({ court: courts[i], kind: 'doubles', t1: x.m[0], t2: x.m[1] }));
  if (best.smallIds.length === 2) out.push({ court: courts[best.splits.length], kind: 'singles', t1: [best.smallIds[0]], t2: [best.smallIds[1]] });
  if (best.smallIds.length === 3) out.push({ court: courts[best.splits.length], kind: 'cutthroat', t1: best.smallIds.slice(), t2: [] });
  return { matches: out, sitting: best.sit, notes, cost: best.cost, format: fmt };
}

function pcost(a, b, h, g, preferMixed) {
  const c = h.partners.get(pk(a, b)) || 0;
  return c * c * 40 + (preferMixed ? pairGenderCost(g(a), g(b)) * 12 : 0);
}
function ocost(p, q, h, g) {
  let c = 0; for (const a of p) for (const b of q) { const n = h.opps.get(pk(a, b)) || 0; c += n * n * 3; }
  // gender balance across the net: MM vs MF is awkward
  const gs = t => t.map(g).sort().join('');
  if (gs(p) && gs(q) && gs(p).length === 2 && gs(q).length === 2 && gs(p) !== gs(q)) c += 4;
  return c;
}
function totalCost(matches, h, g, preferMixed) {
  let c = 0;
  for (const [p, q] of matches) { c += pcost(p[0], p[1], h, g, preferMixed) + pcost(q[0], q[1], h, g, preferMixed) + ocost(p, q, h, g); }
  return c;
}
function rotatePairs(ind, g, rng, preferMixed) {
  const M = shuffle(ind.filter(i => g(i) === 'M'), rng), F = shuffle(ind.filter(i => g(i) === 'F'), rng), U = shuffle(ind.filter(i => g(i) !== 'M' && g(i) !== 'F'), rng);
  let list;
  if (preferMixed) {
    const pairs = [];
    while (M.length && F.length) pairs.push([M.pop(), F.pop()]);
    const rest = shuffle(M.concat(F), rng).concat(U);
    // pair U with leftover gender first
    const left = shuffle(rest, rng);
    for (let i = 0; i + 1 < left.length; i += 2) pairs.push([left[i], left[i + 1]]);
    return pairs;
  }
  list = shuffle(ind, rng); const pairs = [];
  for (let i = 0; i + 1 < list.length; i += 2) pairs.push([list[i], list[i + 1]]);
  return pairs;
}
function matchPairs(pairs, rng) {
  const s = shuffle(pairs, rng); const m = [];
  for (let i = 0; i + 1 < s.length; i += 2) m.push([s[i], s[i + 1]]);
  return m;
}
// local search: swap individuals between pairs (not fixed team members) and swap pairs between matches
function improve(matches, h, g, preferMixed, fixed) {
  const m = matches.map(x => [x[0].slice(), x[1].slice()]);
  const mc = mm => pcost(mm[0][0], mm[0][1], h, g, preferMixed) + pcost(mm[1][0], mm[1][1], h, g, preferMixed) + ocost(mm[0], mm[1], h, g);
  const costs = m.map(mc);
  const slots = []; m.forEach((mm, i) => [0, 1].forEach(t => [0, 1].forEach(k => slots.push([i, t, k]))));
  let improved = true, guard = 0;
  while (improved && guard++ < 30) {
    improved = false;
    for (let x = 0; x < slots.length; x++) for (let y = x + 1; y < slots.length; y++) {
      const [i1, t1, k1] = slots[x], [i2, t2, k2] = slots[y];
      if (i1 === i2 && t1 === t2) continue;
      const a = m[i1][t1][k1], b = m[i2][t2][k2];
      if (fixed.has(a) || fixed.has(b)) continue;
      const before = costs[i1] + (i1 !== i2 ? costs[i2] : 0);
      m[i1][t1][k1] = b; m[i2][t2][k2] = a;
      const c1 = mc(m[i1]), c2 = i1 !== i2 ? mc(m[i2]) : 0;
      if (c1 + c2 < before - 1e-9) { costs[i1] = c1; if (i1 !== i2) costs[i2] = c2; improved = true; }
      else { m[i1][t1][k1] = a; m[i2][t2][k2] = b; }
    }
    for (let i = 0; i < m.length; i++) for (let j = i + 1; j < m.length; j++) for (let t = 0; t < 2; t++) for (let u = 0; u < 2; u++) {
      const a = m[i][t], b = m[j][u]; m[i][t] = b; m[j][u] = a;
      const c1 = mc(m[i]), c2 = mc(m[j]);
      if (c1 + c2 < costs[i] + costs[j] - 1e-9) { costs[i] = c1; costs[j] = c2; improved = true; } else { m[i][t] = a; m[j][u] = b; }
    }
  }
  return m;
}
// ---- bonus (Swiss): high with high
function bonusPairs(ind, teams, g, rk, preferMixed) {
  const pairs = [];
  let M = ind.filter(i => g(i) === 'M').sort((a, b) => rk(a) - rk(b));
  let F = ind.filter(i => g(i) === 'F').sort((a, b) => rk(a) - rk(b));
  let rest = ind.filter(i => g(i) !== 'M' && g(i) !== 'F');
  if (preferMixed) {
    while (M.length >= 2 && F.length >= 2) { const [m1, m2] = M.splice(0, 2), [f1, f2] = F.splice(0, 2); pairs.push([m1, f2], [m2, f1]); }
  }
  rest = rest.concat(M, F).sort((a, b) => rk(a) - rk(b));
  while (rest.length >= 4) { const [a, b, c, d] = rest.splice(0, 4); pairs.push([a, d], [b, c]); }
  if (rest.length === 2) pairs.push(rest.splice(0, 2));
  return pairs.concat(teams.map(t => t.slice()));
}
function bonusMatches(pairs, rk) {
  const r = p => (rk(p[0]) + rk(p[1])) / 2;
  // pairs were built in balanced couples; keep couples together when they are adjacent by rating
  const s = pairs.slice().sort((a, b) => r(a) - r(b));
  const m = []; for (let i = 0; i + 1 < s.length; i += 2) m.push([s[i], s[i + 1]]);
  return m;
}

// ---- standings
function computeStandings(session) {
  const st = new Map();
  for (const p of session.players) st.set(p.id, { id: p.id, name: p.name, g: p.g, w: 0, l: 0, pf: 0, pa: 0, gp: 0, sits: 0, active: p.active, removed: !!p.removed });
  for (const r of session.rounds) {
    if (r.type !== 'medal' && (r.status === 'done' || r.status === 'playing')) (r.sitting || []).forEach(id => st.has(id) && st.get(id).sits++);
    if (r.type === 'medal' && !session.settings.medalCounts) continue;
    for (const m of r.matches) {
      if (m.status !== 'final') continue;
      const ids = [...m.t1, ...m.t2];
      ids.forEach(id => st.has(id) && st.get(id).gp++);
      if (m.kind === 'cutthroat') continue; // fun game: counts toward games played only
      const w1 = m.s1 > m.s2; // for a best-of series s1/s2 are games won: the match winner takes the win
      // points come from every game played (a series stores its games); a single game uses its score
      const hasGames = Array.isArray(m.games) && m.games.length > 0;
      const p1 = hasGames ? m.games.reduce((n, g) => n + g[0], 0) : m.s1, p2 = hasGames ? m.games.reduce((n, g) => n + g[1], 0) : m.s2;
      for (const id of m.t1) { const s = st.get(id); if (!s) continue; s.pf += p1; s.pa += p2; w1 ? s.w++ : s.l++; }
      for (const id of m.t2) { const s = st.get(id); if (!s) continue; s.pf += p2; s.pa += p1; w1 ? s.l++ : s.w++; }
    }
  }
  const arr = [...st.values()].filter(s => !s.removed);
  arr.forEach(s => { s.pd = s.pf - s.pa; s.pct = (s.w + s.l) ? s.w / (s.w + s.l) : 0; });
  arr.sort(rankCmp(session.settings && session.settings.rankBy));
  return arr;
}
// "Rank by": wins (win %, default), points (total points scored), or diff (point differential).
// Every option falls back through the other measures, then name, so the order is always stable.
const RANK_BY = ['wins', 'points', 'diff'];
function rankCmp(by) {
  const nm = (a, b) => (a.name || '').localeCompare(b.name || '');
  if (by === 'points') return (a, b) => b.pf - a.pf || b.pd - a.pd || b.pct - a.pct || b.w - a.w || nm(a, b);
  if (by === 'diff') return (a, b) => b.pd - a.pd || b.pf - a.pf || b.pct - a.pct || b.w - a.w || nm(a, b);
  return (a, b) => b.pct - a.pct || b.w - a.w || b.pd - a.pd || b.pf - a.pf || nm(a, b);
}
function teamStandings(session, ind) {
  const by = new Map(ind.map(s => [s.id, s]));
  const out = [];
  for (const t of session.teams) {
    const a = by.get(t.p1), b = by.get(t.p2); if (!a || !b) continue;
    out.push({ teamId: t.id, ids: [t.p1, t.p2], name: a.name + ' & ' + b.name, w: Math.min(a.w, b.w), l: Math.min(a.l, b.l), pd: Math.round((a.pd + b.pd) / 2), pct: (a.pct + b.pct) / 2, pf: (a.pf + b.pf) / 2 });
  }
  out.sort(rankCmp(session.settings && session.settings.rankBy));
  return out;
}

// medal matches
function medalMatches(session, format, courts, activeIds) {
  const st = computeStandings(session).filter(s => activeIds.has(s.id));
  const notes = []; const ms = [];
  if (format === 'teams') {
    const ts = teamStandings(session, st);
    // add best individual pairs is out of scope; use fixed teams only
    if (ts.length < 2) return { matches: [], notes: ['Need at least 2 fixed teams checked in for a team medal round.'] };
    ms.push({ medal: 'gold', kind: 'doubles', t1: ts[0].ids, t2: ts[1].ids });
    if (ts.length >= 4) ms.push({ medal: 'bronze', kind: 'doubles', t1: ts[2].ids, t2: ts[3].ids });
  } else if (format === 'mixed') {
    const M = st.filter(s => s.g === 'M'), F = st.filter(s => s.g === 'F');
    if (M.length < 2 || F.length < 2) return { matches: [], notes: ['Need 2 men and 2 women checked in for a mixed medal round.'] };
    ms.push({ medal: 'gold', kind: 'doubles', t1: [M[0].id, F[1].id], t2: [M[1].id, F[0].id] });
    if (M.length >= 4 && F.length >= 4) ms.push({ medal: 'bronze', kind: 'doubles', t1: [M[2].id, F[3].id], t2: [M[3].id, F[2].id] });
  } else {
    if (st.length < 4) return { matches: [], notes: ['Need 4 checked-in players for a medal round.'] };
    const s = st.map(x => x.id);
    ms.push({ medal: 'gold', kind: 'doubles', t1: [s[0], s[3]], t2: [s[1], s[2]] });
    if (s.length >= 8) ms.push({ medal: 'bronze', kind: 'doubles', t1: [s[4], s[7]], t2: [s[5], s[6]] });
  }
  if (ms.length > courts.length) { ms.length = courts.length; notes.push('Only one court available, so only the gold match was created.'); }
  ms.forEach((m, i) => m.court = courts[i]);
  const used = new Set(ms.flatMap(m => [...m.t1, ...m.t2]));
  return { matches: ms, sitting: [...activeIds].filter(id => !used.has(id)), notes };
}

const __api = { rankCmp, RANK_BY, generateRound, ladderKeys, chunkUnits, buildHistory, computeStandings, teamStandings, medalMatches, pk, mulberry32 };
if (typeof module !== 'undefined' && module.exports) module.exports = __api; else window.PLScheduler = __api;
