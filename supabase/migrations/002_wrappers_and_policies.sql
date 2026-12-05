-- Expected errors come back as 200 + {"error","status"} so browsers don't log failed requests.
create or replace function public.pl_create_session(p_name text default null, p_state jsonb default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin return pl_private.create_session(p_name, p_state);
exception when sqlstate 'P0400' or sqlstate 'P0403' or sqlstate 'P0404' or sqlstate 'P0429' then
  return jsonb_build_object('error', sqlerrm, 'status', substr(sqlstate, 3)::int);
end $$;
create or replace function public.pl_admin_save(p_id text, p_key text, p_expected_version integer, p_state jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin return pl_private.admin_save(p_id, p_key, p_expected_version, p_state);
exception when sqlstate 'P0400' or sqlstate 'P0403' or sqlstate 'P0404' or sqlstate 'P0429' then
  return jsonb_build_object('error', sqlerrm, 'status', substr(sqlstate, 3)::int);
end $$;
create or replace function public.pl_admin_undo(p_id text, p_key text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin return pl_private.admin_undo(p_id, p_key);
exception when sqlstate 'P0400' or sqlstate 'P0403' or sqlstate 'P0404' or sqlstate 'P0429' then
  return jsonb_build_object('error', sqlerrm, 'status', substr(sqlstate, 3)::int);
end $$;
create or replace function public.pl_delete_session(p_id text, p_key text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin return pl_private.delete_session(p_id, p_key);
exception when sqlstate 'P0400' or sqlstate 'P0403' or sqlstate 'P0404' or sqlstate 'P0429' then
  return jsonb_build_object('error', sqlerrm, 'status', substr(sqlstate, 3)::int);
end $$;
create or replace function public.pl_submit_score(p_id text, p_match_id text, p_s1 integer default null, p_s2 integer default null,
  p_scores integer[] default null, p_capped boolean default false, p_by text default null, p_base_at bigint default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin return pl_private.submit_score(p_id, p_match_id, p_s1, p_s2, p_scores, p_capped, p_by, p_base_at);
exception when sqlstate 'P0400' or sqlstate 'P0403' or sqlstate 'P0404' or sqlstate 'P0429' then
  return jsonb_build_object('error', sqlerrm, 'status', substr(sqlstate, 3)::int);
end $$;

-- Explicit deny-all policies for API roles (documents intent; tables are also in a non-exposed schema with no grants)
create policy deny_api_roles on pl_private.sessions as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_api_roles on pl_private.session_history as restrictive for all to anon, authenticated using (false) with check (false);
create policy deny_api_roles on pl_private.rate_limits as restrictive for all to anon, authenticated using (false) with check (false);
