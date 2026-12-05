-- Housekeeping: index for cleanup; sessions untouched for 120 days are removed opportunistically on session creation.
create index if not exists sessions_updated_at_idx on pl_private.sessions (updated_at);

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
  if random() < 0.05 then
    delete from pl_private.sessions where updated_at < now() - interval '120 days';
  end if;
  return jsonb_build_object('id', v_id, 'key', v_key);
end $$;
revoke all on function pl_private.create_session(text, jsonb) from public;
grant execute on function pl_private.create_session(text, jsonb) to anon, authenticated;
