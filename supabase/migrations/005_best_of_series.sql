-- 005: best-of-3 / best-of-5 series.
-- Players enter a series game by game through pl_submit_series (the whole games list is sent each time). The match stays
-- pending until one side has the games it needs, then becomes final with s1/s2 = games won. Single games keep using
-- pl_submit_score, which now refuses a match that is set up as a series so an out-of-date page cannot record it as one game.

create or replace function pl_private.submit_score(p_id text, p_match_id text, p_s1 integer, p_s2 integer,
  p_scores integer[], p_capped boolean, p_by text, p_base_at bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s pl_private.sessions; st jsonb; rnd jsonb; m jsonb; ri integer; mi integer;
  gto integer; wby integer; hi integer; lo integer; v_by text; now_ms bigint; msg text; sc integer[];
begin
  perform pl_private.rate('score:' || coalesce(p_id, ''), 120, 60);
  perform pl_private.rate('scoreip:' || pl_private.client_ip(), 60, 60);
  if p_id is null or p_id !~ '^[a-f0-9]{16}$' then raise exception 'Session not found.' using errcode = 'P0404'; end if;
  select * into s from pl_private.sessions where id = p_id for update;
  if not found then raise exception 'Session not found.' using errcode = 'P0404'; end if;
  st := s.state;
  if coalesce((st -> 'settings' ->> 'allowPlayerScores')::boolean, true) is not true then
    raise exception 'The organizer is entering scores for this session.' using errcode = 'P0403';
  end if;
  select (x.ord - 1)::int, x.r into ri, rnd from jsonb_array_elements(st -> 'rounds') with ordinality x(r, ord)
   where x.r ->> 'status' = 'playing' limit 1;
  if ri is null then raise exception 'Only games in the current round can be scored here. Ask the organizer to fix older games.' using errcode = 'P0400'; end if;
  select (x.ord - 1)::int, x.mm into mi, m from jsonb_array_elements(rnd -> 'matches') with ordinality x(mm, ord)
   where x.mm ->> 'id' = p_match_id limit 1;
  if mi is null then raise exception 'Only games in the current round can be scored here. Ask the organizer to fix older games.' using errcode = 'P0400'; end if;
  if coalesce((m ->> 'bestOf')::int, 1) > 1 and m ->> 'kind' <> 'cutthroat' then
    raise exception 'This match is a best-of series. Refresh the page and enter each game.' using errcode = 'P0400';
  end if;

  v_by := left(btrim(regexp_replace(coalesce(p_by, ''), '[<>]', '', 'g')), 40);
  if v_by = '' then v_by := 'Player'; end if;
  now_ms := (extract(epoch from clock_timestamp()) * 1000)::bigint;

  if m ->> 'kind' = 'cutthroat' then
    sc := p_scores;
    if sc is null or cardinality(sc) <> 3 or exists (select 1 from unnest(sc) v where v is null or v < 0 or v > 99) then
      raise exception 'Enter all three scores.' using errcode = 'P0400';
    end if;
    if m ->> 'status' = 'final' and (p_base_at is null or (m ->> 'at') is distinct from p_base_at::text) then
      return jsonb_build_object('conflict', true, 'error', 'Someone already entered this score.', 'current', m);
    end if;
    m := m || jsonb_build_object('scores', to_jsonb(sc), 's1', (select max(v) from unnest(sc) v), 's2', 0);
    msg := 'Court ' || (m ->> 'court') || ': ' || array_to_string(sc, '-') || ' entered by ' || v_by;
  else
    if p_s1 is null or p_s2 is null or p_s1 < 0 or p_s2 < 0 or p_s1 > 99 or p_s2 > 99 then
      raise exception 'Scores must be whole numbers.' using errcode = 'P0400';
    end if;
    if p_s1 = p_s2 then raise exception 'A game cannot end tied.' using errcode = 'P0400'; end if;
    if not coalesce(p_capped, false) then
      gto := coalesce((st -> 'settings' ->> 'gameTo')::int, 11);
      wby := coalesce((st -> 'settings' ->> 'winBy')::int, 2);
      hi := greatest(p_s1, p_s2); lo := least(p_s1, p_s2);
      if hi < gto then raise exception 'Games go to %. If time ran out, tick "Time cap".', gto using errcode = 'P0400'; end if;
      if hi - lo < wby then raise exception 'Must win by %.', wby using errcode = 'P0400'; end if;
      if hi > gto and hi - lo <> wby then raise exception 'Past %, the winner should be ahead by exactly %.', gto, wby using errcode = 'P0400'; end if;
    end if;
    if m ->> 'status' = 'final' and (p_base_at is null or (m ->> 'at') is distinct from p_base_at::text)
       and not ((m ->> 's1')::int is not distinct from p_s1 and (m ->> 's2')::int is not distinct from p_s2) then
      return jsonb_build_object('conflict', true, 'error', format('A score was already entered: %s-%s. Replace it?', m ->> 's1', m ->> 's2'), 'current', m);
    end if;
    m := m || jsonb_build_object('s1', p_s1, 's2', p_s2, 'capped', coalesce(p_capped, false));
    msg := 'Court ' || (m ->> 'court') || ': ' || p_s1 || '-' || p_s2 || ' entered by ' || v_by;
  end if;
  m := m || jsonb_build_object('status', 'final', 'by', v_by, 'at', now_ms);
  st := jsonb_set(st, array['rounds', ri::text, 'matches', mi::text], m);
  st := jsonb_set(st, '{log}', coalesce(st -> 'log', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now_ms, 'msg', msg)));
  if jsonb_array_length(st -> 'log') > 400 then
    st := jsonb_set(st, '{log}', (select jsonb_agg(e order by o) from jsonb_array_elements(st -> 'log') with ordinality y(e, o)
                                   where o > jsonb_array_length(st -> 'log') - 300));
  end if;
  perform pl_private.push_history(s);
  update pl_private.sessions set state = st, version = s.version + 1, updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'version', s.version + 1, 'match', m);
end $$;
revoke all on function pl_private.submit_score(text, text, integer, integer, integer[], boolean, text, bigint) from public;
grant execute on function pl_private.submit_score(text, text, integer, integer, integer[], boolean, text, bigint) to anon, authenticated;

create or replace function pl_private.submit_series(p_id text, p_match_id text, p_games jsonb, p_by text, p_base_at bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s pl_private.sessions; st jsonb; rnd jsonb; m jsonb; ri integer; mi integer;
  gto integer; wby integer; bo integer; need integer; v_by text; now_ms bigint; msg text;
  g jsonb; n integer; a integer; b integer; cap boolean; w1 integer := 0; w2 integer := 0; ok_games jsonb := '[]'::jsonb;
  any_cap boolean := false; decided boolean; last_g jsonb;
begin
  perform pl_private.rate('score:' || coalesce(p_id, ''), 120, 60);
  perform pl_private.rate('scoreip:' || pl_private.client_ip(), 60, 60);
  if p_id is null or p_id !~ '^[a-f0-9]{16}$' then raise exception 'Session not found.' using errcode = 'P0404'; end if;
  select * into s from pl_private.sessions where id = p_id for update;
  if not found then raise exception 'Session not found.' using errcode = 'P0404'; end if;
  st := s.state;
  if coalesce((st ->> 'ended')::boolean, false) then raise exception 'This session has ended.' using errcode = 'P0400'; end if;
  if coalesce((st -> 'settings' ->> 'allowPlayerScores')::boolean, true) is not true then
    raise exception 'The organizer is entering scores for this session.' using errcode = 'P0403';
  end if;
  select (x.ord - 1)::int, x.r into ri, rnd from jsonb_array_elements(st -> 'rounds') with ordinality x(r, ord)
   where x.r ->> 'status' = 'playing' limit 1;
  if ri is null then raise exception 'Only games in the current round can be scored here. Ask the organizer to fix older games.' using errcode = 'P0400'; end if;
  select (x.ord - 1)::int, x.mm into mi, m from jsonb_array_elements(rnd -> 'matches') with ordinality x(mm, ord)
   where x.mm ->> 'id' = p_match_id limit 1;
  if mi is null then raise exception 'Only games in the current round can be scored here. Ask the organizer to fix older games.' using errcode = 'P0400'; end if;
  bo := coalesce((m ->> 'bestOf')::int, 1);
  if bo not in (3, 5) or m ->> 'kind' = 'cutthroat' then raise exception 'This match is a single game.' using errcode = 'P0400'; end if;
  need := (bo + 1) / 2;
  if p_games is null or jsonb_typeof(p_games) <> 'array' or jsonb_array_length(p_games) > bo then
    raise exception 'A best-of-% match has at most % games.', bo, bo using errcode = 'P0400';
  end if;
  v_by := left(btrim(regexp_replace(coalesce(p_by, ''), '[<>]', '', 'g')), 40);
  if v_by = '' then v_by := 'Player'; end if;
  now_ms := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  gto := coalesce((st -> 'settings' ->> 'gameTo')::int, 11);
  wby := coalesce((st -> 'settings' ->> 'winBy')::int, 2);

  n := 0;
  for g in select value from jsonb_array_elements(p_games) loop
    n := n + 1;
    if jsonb_typeof(g) <> 'array' or jsonb_array_length(g) < 2 or jsonb_typeof(g -> 0) <> 'number' or jsonb_typeof(g -> 1) <> 'number' then
      raise exception 'Game %: enter both scores.', n using errcode = 'P0400';
    end if;
    if w1 >= need or w2 >= need then raise exception 'The series was already decided before game %.', n using errcode = 'P0400'; end if;
    a := (g ->> 0)::int; b := (g ->> 1)::int;
    cap := coalesce((g ->> 2)::int, 0) = 1;
    if a < 0 or b < 0 or a > 99 or b > 99 then raise exception 'Game %: scores must be whole numbers.', n using errcode = 'P0400'; end if;
    if a = b then raise exception 'Game %: a game cannot end tied.', n using errcode = 'P0400'; end if;
    if not cap then
      if greatest(a, b) < gto then raise exception 'Game %: games go to %. If time ran out, tick "Time cap".', n, gto using errcode = 'P0400'; end if;
      if greatest(a, b) - least(a, b) < wby then raise exception 'Game %: must win by %.', n, wby using errcode = 'P0400'; end if;
      if greatest(a, b) > gto and greatest(a, b) - least(a, b) <> wby then raise exception 'Game %: past %, the winner should be ahead by exactly %.', n, gto, wby using errcode = 'P0400'; end if;
    end if;
    if cap then any_cap := true; end if;
    if a > b then w1 := w1 + 1; else w2 := w2 + 1; end if;
    ok_games := ok_games || jsonb_build_array(jsonb_build_array(a, b, case when cap then 1 else 0 end));
  end loop;

  if m ->> 'status' = 'final' and (p_base_at is null or (m ->> 'at') is distinct from p_base_at::text) and (m -> 'games') is distinct from ok_games then
    return jsonb_build_object('conflict', true, 'error', format('A score was already entered: %s-%s in games. Replace it?', m ->> 's1', m ->> 's2'), 'current', m);
  end if;

  decided := w1 >= need or w2 >= need;
  if n = 0 then
    m := m || jsonb_build_object('games', null, 's1', null, 's2', null, 'status', 'pending', 'by', null, 'at', null, 'capped', false);
    msg := 'Court ' || (m ->> 'court') || ': series cleared by ' || v_by;
  elsif decided then
    m := m || jsonb_build_object('games', ok_games, 's1', w1, 's2', w2, 'status', 'final', 'by', v_by, 'at', now_ms, 'capped', any_cap);
    msg := 'Court ' || (m ->> 'court') || ': series ' || w1 || '-' || w2 || ' entered by ' || v_by;
  else
    last_g := ok_games -> (n - 1);
    m := m || jsonb_build_object('games', ok_games, 's1', null, 's2', null, 'status', 'pending', 'by', v_by, 'at', null, 'capped', any_cap);
    msg := 'Court ' || (m ->> 'court') || ': game ' || n || ' ' || (last_g ->> 0) || '-' || (last_g ->> 1) || ' entered by ' || v_by || ' (series ' || w1 || '-' || w2 || ')';
  end if;
  st := jsonb_set(st, array['rounds', ri::text, 'matches', mi::text], m);
  st := jsonb_set(st, '{log}', coalesce(st -> 'log', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('at', now_ms, 'msg', msg)));
  if jsonb_array_length(st -> 'log') > 400 then
    st := jsonb_set(st, '{log}', (select jsonb_agg(e order by o) from jsonb_array_elements(st -> 'log') with ordinality y(e, o)
                                   where o > jsonb_array_length(st -> 'log') - 300));
  end if;
  perform pl_private.push_history(s);
  update pl_private.sessions set state = st, version = s.version + 1, updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'version', s.version + 1, 'match', m, 'decided', decided);
end $$;
revoke all on function pl_private.submit_series(text, text, jsonb, text, bigint) from public;
grant execute on function pl_private.submit_series(text, text, jsonb, text, bigint) to anon, authenticated;

create or replace function public.pl_submit_series(p_id text, p_match_id text, p_games jsonb, p_by text default null, p_base_at bigint default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin return pl_private.submit_series(p_id, p_match_id, p_games, p_by, p_base_at);
exception when sqlstate 'P0400' or sqlstate 'P0403' or sqlstate 'P0404' or sqlstate 'P0429' then
  return jsonb_build_object('error', sqlerrm, 'status', substr(sqlstate, 3)::int);
end $$;
revoke all on function public.pl_submit_series(text, text, jsonb, text, bigint) from public;
grant execute on function public.pl_submit_series(text, text, jsonb, text, bigint) to anon, authenticated;
