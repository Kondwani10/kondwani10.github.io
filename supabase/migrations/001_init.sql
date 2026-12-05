-- Pickleball Zero multi-phone backend
-- Design: one row per session holding the whole session document (jsonb).
-- Tables live in a NON-exposed schema (pl_private) with RLS on and no policies,
-- so the anon key cannot read, list, or write them through the Data API.
-- The only API surface is a small set of public RPC wrappers (SECURITY INVOKER)
-- that call SECURITY DEFINER functions in pl_private, which validate everything.

create schema if not exists pl_private;
revoke all on schema pl_private from public;

create table pl_private.sessions (
  id text primary key check (id ~ '^[a-f0-9]{16}$'),
  name text not null default 'Pickleball Zero' check (char_length(name) <= 60),
  admin_key_hash text not null,                      -- hex sha256 of the admin key (pgcrypto digest)
  state jsonb not null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table pl_private.session_history (
  id bigint generated always as identity primary key,
  session_id text not null references pl_private.sessions(id) on delete cascade,
  version integer not null,
  state jsonb not null,
  created_at timestamptz not null default now()
);
create index session_history_session_id_idx on pl_private.session_history (session_id, id desc);

create table pl_private.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
create index rate_limits_window_idx on pl_private.rate_limits (window_start);

alter table pl_private.sessions enable row level security;
alter table pl_private.session_history enable row level security;
alter table pl_private.rate_limits enable row level security;
revoke all on all tables in schema pl_private from public, anon, authenticated;

-- ---------- helpers

create or replace function pl_private.client_ip() returns text
language sql stable set search_path = '' as $$
  select coalesce(
    split_part(coalesce((nullif(current_setting('request.headers', true), '')::json ->> 'x-forwarded-for'), ''), ',', 1),
    'unknown')
$$;

create or replace function pl_private.rate(p_bucket text, p_max integer, p_window_seconds integer) returns void
language plpgsql security definer set search_path = '' as $$
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  n integer;
begin
  insert into pl_private.rate_limits as r (bucket, window_start, hits) values (p_bucket, w, 1)
  on conflict (bucket, window_start) do update set hits = r.hits + 1
  returning hits into n;
  if n > p_max then
    raise exception 'Too many requests. Please wait a minute and try again.' using errcode = 'P0429';
  end if;
  if random() < 0.01 then
    delete from pl_private.rate_limits where window_start < now() - interval '1 day';
  end if;
end $$;

create or replace function pl_private.key_hash(p_key text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(convert_to(coalesce(p_key, ''), 'UTF8'), 'sha256'), 'hex')
$$;

-- admin key check. Never raises, so the failed-attempt counter (per client IP) is committed.
create or replace function pl_private.admin_ok(p_id text, p_key text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare h text; w timestamptz := to_timestamp(floor(extract(epoch from now()) / 600) * 600); n integer;
begin
  select hits into n from pl_private.rate_limits where bucket = 'badkey:' || pl_private.client_ip() and window_start = w;
  if coalesce(n, 0) >= 30 then return false; end if;           -- too many wrong keys from this client: refuse for ~10 min
  select admin_key_hash into h from pl_private.sessions where id = p_id;
  if h is not null and p_key is not null and length(p_key) >= 16 and pl_private.key_hash(p_key) = h then return true; end if;
  insert into pl_private.rate_limits as r (bucket, window_start, hits) values ('badkey:' || pl_private.client_ip(), w, 1)
  on conflict (bucket, window_start) do update set hits = r.hits + 1;
  return false;
end $$;

create or replace function pl_private.push_history(s pl_private.sessions) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into pl_private.session_history (session_id, version, state) values (s.id, s.version, s.state);
  delete from pl_private.session_history h
   where h.session_id = s.id
     and h.id not in (select id from pl_private.session_history where session_id = s.id order by id desc limit 40);
end $$;

-- realtime: a tiny public broadcast "version bumped" ping per session topic (no data in it)
create or replace function pl_private.notify_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(jsonb_build_object('v', new.version), 'v', 'pl:' || new.id, false);
  return null;
exception when others then
  return null; -- never block a write because of realtime
end $$;

create trigger sessions_notify after insert or update of version on pl_private.sessions
for each row execute function pl_private.notify_change();

create or replace function pl_private.validate_state(p_state jsonb) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_state) <> 'object'
     or jsonb_typeof(p_state -> 'players') <> 'array'
     or jsonb_typeof(p_state -> 'rounds') <> 'array'
     or jsonb_typeof(p_state -> 'courts') <> 'array'
     or jsonb_typeof(p_state -> 'teams') <> 'array'
     or jsonb_typeof(p_state -> 'settings') <> 'object' then
    raise exception 'Bad session data.' using errcode = 'P0400';
  end if;
  if pg_column_size(p_state) > 400000 or length(p_state::text) > 1500000 then
    raise exception 'Session is too large.' using errcode = 'P0400';
  end if;
  if jsonb_array_length(p_state -> 'players') > 300 or jsonb_array_length(p_state -> 'rounds') > 400 then
    raise exception 'Session is too large.' using errcode = 'P0400';
  end if;
  if p_state ? 'adminKey' then
    raise exception 'Bad session data.' using errcode = 'P0400';
  end if;
end $$;

-- ---------- definer implementations
create or replace function pl_private.create_session(p_name text, p_state jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id text := encode(extensions.gen_random_bytes(8), 'hex');
  v_key text := translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_');
  v_name text := left(coalesce(nullif(btrim(regexp_replace(coalesce(p_name, ''), '[<>]', '', 'g')), ''), 'Pickleball Zero'), 40);
  v_state jsonb;
begin
  perform pl_private.rate('create:' || pl_private.client_ip(), 30, 3600);
  perform pl_private.rate('create:all', 600, 3600);
  v_state := coalesce(p_state, '{}'::jsonb);
  if v_state = '{}'::jsonb then
    v_state := jsonb_build_object('players', '[]'::jsonb, 'teams', '[]'::jsonb, 'courts', '[]'::jsonb, 'rounds', '[]'::jsonb,
      'log', '[]'::jsonb, 'nextMode', 'regular', 'medalFormat', null,
      'settings', jsonb_build_object('gameTo', 11, 'winBy', 2, 'timeCapMin', 15, 'autoAdvance', false, 'preferMixed', true,
        'smallCourt', 'auto', 'medalCounts', false, 'scoreMode', 'final', 'allowPlayerScores', true));
  end if;
  perform pl_private.validate_state(v_state);
  v_state := v_state || jsonb_build_object('id', v_id, 'name', v_name, 'created', (extract(epoch from now()) * 1000)::bigint);
  insert into pl_private.sessions (id, name, admin_key_hash, state) values (v_id, v_name, pl_private.key_hash(v_key), v_state);
  return jsonb_build_object('id', v_id, 'key', v_key);
end $$;

create or replace function pl_private.get_session(p_id text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s pl_private.sessions;
begin
  if p_id is null or p_id !~ '^[a-f0-9]{16}$' then return null; end if;
  select * into s from pl_private.sessions where id = p_id;
  if not found then return null; end if;
  return jsonb_build_object('id', s.id, 'name', s.name, 'version', s.version,
    'updated', (extract(epoch from s.updated_at) * 1000)::bigint,
    'serverTime', (extract(epoch from now()) * 1000)::bigint, 'state', s.state);
end $$;

create or replace function pl_private.check_key(p_id text, p_key text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  return pl_private.admin_ok(p_id, p_key);
end $$;

create or replace function pl_private.admin_save(p_id text, p_key text, p_expected_version integer, p_state jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s pl_private.sessions; v_name text;
begin
  if not pl_private.admin_ok(p_id, p_key) then return jsonb_build_object('error', 'Organizer link required for that.', 'status', 403); end if;
  perform pl_private.rate('save:' || p_id, 240, 60);
  select * into s from pl_private.sessions where id = p_id for update;
  if s.version <> p_expected_version then
    return jsonb_build_object('conflict', true, 'version', s.version);
  end if;
  perform pl_private.validate_state(p_state);
  v_name := left(coalesce(nullif(btrim(regexp_replace(coalesce(p_state ->> 'name', ''), '[<>]', '', 'g')), ''), s.name), 40);
  perform pl_private.push_history(s);
  update pl_private.sessions
     set state = p_state || jsonb_build_object('id', s.id, 'name', v_name),
         name = v_name, version = s.version + 1, updated_at = now()
   where id = p_id;
  return jsonb_build_object('ok', true, 'version', s.version + 1);
end $$;

create or replace function pl_private.admin_undo(p_id text, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s pl_private.sessions; h pl_private.session_history;
begin
  if not pl_private.admin_ok(p_id, p_key) then return jsonb_build_object('error', 'Organizer link required for that.', 'status', 403); end if;
  perform pl_private.rate('save:' || p_id, 240, 60);
  select * into s from pl_private.sessions where id = p_id for update;
  select * into h from pl_private.session_history where session_id = p_id order by id desc limit 1;
  if not found then raise exception 'Nothing to undo.' using errcode = 'P0400'; end if;
  delete from pl_private.session_history where id = h.id;
  update pl_private.sessions set state = h.state, name = coalesce(h.state ->> 'name', name),
         version = s.version + 1, updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true, 'version', s.version + 1);
end $$;

create or replace function pl_private.delete_session(p_id text, p_key text) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not pl_private.admin_ok(p_id, p_key) then return jsonb_build_object('error', 'Organizer link required for that.', 'status', 403); end if;
  delete from pl_private.sessions where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

-- player score submission: only for games in the round that is currently playing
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

-- ---------- public API (SECURITY INVOKER wrappers; only these are reachable with the anon key)
create or replace function public.pl_create_session(p_name text default null, p_state jsonb default null) returns jsonb
language sql security invoker set search_path = '' as $$ select pl_private.create_session(p_name, p_state) $$;
create or replace function public.pl_get_session(p_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$ select pl_private.get_session(p_id) $$;
create or replace function public.pl_check_key(p_id text, p_key text) returns boolean
language sql security invoker set search_path = '' as $$ select pl_private.check_key(p_id, p_key) $$;
create or replace function public.pl_admin_save(p_id text, p_key text, p_expected_version integer, p_state jsonb) returns jsonb
language sql security invoker set search_path = '' as $$ select pl_private.admin_save(p_id, p_key, p_expected_version, p_state) $$;
create or replace function public.pl_admin_undo(p_id text, p_key text) returns jsonb
language sql security invoker set search_path = '' as $$ select pl_private.admin_undo(p_id, p_key) $$;
create or replace function public.pl_delete_session(p_id text, p_key text) returns jsonb
language sql security invoker set search_path = '' as $$ select pl_private.delete_session(p_id, p_key) $$;
create or replace function public.pl_submit_score(p_id text, p_match_id text, p_s1 integer default null, p_s2 integer default null,
  p_scores integer[] default null, p_capped boolean default false, p_by text default null, p_base_at bigint default null) returns jsonb
language sql security invoker set search_path = '' as $$ select pl_private.submit_score(p_id, p_match_id, p_s1, p_s2, p_scores, p_capped, p_by, p_base_at) $$;

-- ---------- privileges
revoke all on all functions in schema pl_private from public, anon, authenticated;
grant usage on schema pl_private to anon, authenticated;
grant execute on function pl_private.create_session(text, jsonb), pl_private.get_session(text), pl_private.check_key(text, text),
  pl_private.admin_save(text, text, integer, jsonb), pl_private.admin_undo(text, text), pl_private.delete_session(text, text),
  pl_private.submit_score(text, text, integer, integer, integer[], boolean, text, bigint) to anon, authenticated;
revoke all on function public.pl_create_session(text, jsonb), public.pl_get_session(text), public.pl_check_key(text, text),
  public.pl_admin_save(text, text, integer, jsonb), public.pl_admin_undo(text, text), public.pl_delete_session(text, text),
  public.pl_submit_score(text, text, integer, integer, integer[], boolean, text, bigint) from public;
grant execute on function public.pl_create_session(text, jsonb), public.pl_get_session(text), public.pl_check_key(text, text),
  public.pl_admin_save(text, text, integer, jsonb), public.pl_admin_undo(text, text), public.pl_delete_session(text, text),
  public.pl_submit_score(text, text, integer, integer, integer[], boolean, text, bigint) to anon, authenticated;
alter default privileges in schema pl_private revoke execute on functions from public;
