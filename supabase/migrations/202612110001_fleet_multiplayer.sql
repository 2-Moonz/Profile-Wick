create extension if not exists pgcrypto with schema extensions;

create table public.fleet_games (
  id uuid primary key default gen_random_uuid(),
  room_code text not null unique,
  host_id uuid not null,
  guest_id uuid,
  status text not null default 'lobby' check (status in ('lobby', 'placement', 'battle', 'finished')),
  turn_user_id uuid,
  winner_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (guest_id is null or guest_id <> host_id)
);

create table public.fleet_players (
  game_id uuid not null references public.fleet_games(id) on delete cascade,
  user_id uuid not null,
  nation text not null check (nation in ('usa', 'russia')),
  ready boolean not null default false,
  fleet jsonb not null default '[]'::jsonb,
  airstrike_used boolean not null default false,
  recon_used boolean not null default false,
  torpedoes_used smallint not null default 0 check (torpedoes_used between 0 and 2),
  recon_contact_row smallint,
  recon_contact_col smallint,
  recon_origin_row smallint,
  recon_origin_col smallint,
  primary key (game_id, user_id),
  check ((recon_contact_row is null) = (recon_contact_col is null)),
  check ((recon_origin_row is null) = (recon_origin_col is null))
);

create table public.fleet_shots (
  id bigint generated always as identity primary key,
  game_id uuid not null references public.fleet_games(id) on delete cascade,
  attacker_id uuid not null,
  shot_row smallint not null check (shot_row between 0 and 9),
  shot_col smallint not null check (shot_col between 0 and 9),
  kind text not null check (kind in ('shot', 'airstrike', 'torpedo')),
  hit boolean not null,
  created_at timestamptz not null default now(),
  unique (game_id, attacker_id, shot_row, shot_col)
);

create index fleet_games_host_idx on public.fleet_games (host_id, created_at desc);
create index fleet_games_guest_idx on public.fleet_games (guest_id, created_at desc) where guest_id is not null;
create index fleet_shots_attacker_idx on public.fleet_shots (game_id, attacker_id, created_at);

alter table public.fleet_games enable row level security;
alter table public.fleet_players enable row level security;
alter table public.fleet_shots enable row level security;

revoke all on public.fleet_games, public.fleet_players, public.fleet_shots from public, anon, authenticated;
grant all on public.fleet_games, public.fleet_players, public.fleet_shots to service_role;
grant usage, select on all sequences in schema public to service_role;

create or replace function public._fleet_apply_shot(
  p_game_id uuid,
  p_attacker_id uuid,
  p_target_id uuid,
  p_row integer,
  p_col integer,
  p_kind text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text := p_row::text || ',' || p_col::text;
  v_fleet jsonb;
  v_ship jsonb;
  v_updated jsonb;
  v_hit boolean := false;
  v_ship_id text;
  v_sunk boolean := false;
  v_won boolean := false;
begin
  if p_row < 0 or p_row > 9 or p_col < 0 or p_col > 9 then
    raise exception 'That coordinate is off the chart.' using errcode = '22023';
  end if;

  if exists (
    select 1 from public.fleet_shots
    where game_id = p_game_id and attacker_id = p_attacker_id and shot_row = p_row and shot_col = p_col
  ) then
    raise exception 'That square already got a visit.' using errcode = '22023';
  end if;

  select fleet into v_fleet
  from public.fleet_players
  where game_id = p_game_id and user_id = p_target_id
  for update;

  for v_ship in select value from jsonb_array_elements(v_fleet)
  loop
    if v_ship->'cells' @> jsonb_build_array(v_key) then
      v_hit := true;
      v_ship_id := v_ship->>'id';
      exit;
    end if;
  end loop;

  if v_hit then
    select jsonb_agg(
      case when item->>'id' = v_ship_id then
        jsonb_set(item, '{hits}', coalesce(item->'hits', '[]'::jsonb) || jsonb_build_array(v_key))
      else item end
      order by ordinality
    ) into v_updated
    from jsonb_array_elements(v_fleet) with ordinality as ships(item, ordinality);

    update public.fleet_players set fleet = v_updated where game_id = p_game_id and user_id = p_target_id;

    select jsonb_array_length(ship->'hits') >= jsonb_array_length(ship->'cells') into v_sunk
    from jsonb_array_elements(v_updated) as ships(ship)
    where ship->>'id' = v_ship_id;

    select coalesce(bool_and(jsonb_array_length(ship->'hits') >= jsonb_array_length(ship->'cells')), false)
    into v_won
    from jsonb_array_elements(v_updated) as ships(ship);
  end if;

  insert into public.fleet_shots (game_id, attacker_id, shot_row, shot_col, kind, hit)
  values (p_game_id, p_attacker_id, p_row, p_col, p_kind, v_hit);

  return jsonb_build_object('hit', v_hit, 'ship_id', v_ship_id, 'sunk', v_sunk, 'won', v_won, 'row', p_row, 'col', p_col, 'kind', p_kind);
end;
$$;

create or replace function public.fleet_game_state(p_game_id uuid, p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_game public.fleet_games%rowtype;
  v_enemy_id uuid;
  v_own public.fleet_players%rowtype;
  v_enemy_nation text;
  v_enemy_ready boolean;
  v_enemy_fleet jsonb;
  v_shots jsonb;
  v_incoming jsonb;
begin
  select * into v_game from public.fleet_games where id = p_game_id;
  if not found or p_user_id not in (v_game.host_id, v_game.guest_id) then
    raise exception 'That room is not yours (or does not exist).' using errcode = '42501';
  end if;

  v_enemy_id := case when p_user_id = v_game.host_id then v_game.guest_id else v_game.host_id end;
  select * into v_own from public.fleet_players where game_id = p_game_id and user_id = p_user_id;

  if v_enemy_id is not null then
    select nation, ready into v_enemy_nation, v_enemy_ready
    from public.fleet_players where game_id = p_game_id and user_id = v_enemy_id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'row', shot_row, 'col', shot_col, 'hit', hit, 'kind', kind
  ) order by id), '[]'::jsonb) into v_shots
  from public.fleet_shots where game_id = p_game_id and attacker_id = p_user_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'row', shot_row, 'col', shot_col, 'hit', hit, 'kind', kind
  ) order by id), '[]'::jsonb) into v_incoming
  from public.fleet_shots where game_id = p_game_id and attacker_id = v_enemy_id;

  if v_enemy_id is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', ship->>'id',
      'size', jsonb_array_length(ship->'cells'),
      'sunk', jsonb_array_length(ship->'hits') >= jsonb_array_length(ship->'cells'),
      'cells', case when jsonb_array_length(ship->'hits') >= jsonb_array_length(ship->'cells') then ship->'cells' else '[]'::jsonb end,
      'hits', case when jsonb_array_length(ship->'hits') >= jsonb_array_length(ship->'cells') then ship->'hits' else '[]'::jsonb end
    ) order by ship->>'id'), '[]'::jsonb) into v_enemy_fleet
    from public.fleet_players as player
    cross join lateral jsonb_array_elements(player.fleet) as ships(ship)
    where player.game_id = p_game_id and player.user_id = v_enemy_id;
  else
    v_enemy_fleet := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'game_id', v_game.id,
    'room_code', v_game.room_code,
    'status', v_game.status,
    'host_id', v_game.host_id,
    'guest_id', v_game.guest_id,
    'turn_user_id', v_game.turn_user_id,
    'winner_id', v_game.winner_id,
    'user_id', p_user_id,
    'nation', v_own.nation,
    'enemy_nation', v_enemy_nation,
    'own_ready', v_own.ready,
    'enemy_ready', coalesce(v_enemy_ready, false),
    'own_fleet', v_own.fleet,
    'enemy_fleet', v_enemy_fleet,
    'shots', v_shots,
    'incoming', v_incoming,
    'airstrike_used', v_own.airstrike_used,
    'recon_used', v_own.recon_used,
    'torpedoes_used', v_own.torpedoes_used,
    'recon_origin', case when v_own.recon_origin_row is null then null else jsonb_build_object('row', v_own.recon_origin_row, 'col', v_own.recon_origin_col) end,
    'recon_contact', case when v_own.recon_contact_row is null then null else jsonb_build_object('row', v_own.recon_contact_row, 'col', v_own.recon_contact_col) end
  );
end;
$$;

create or replace function public.fleet_game_action(
  p_action text,
  p_user_id uuid,
  p_game_id uuid default null,
  p_code text default null,
  p_nation text default 'usa',
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_game public.fleet_games%rowtype;
  v_enemy_id uuid;
  v_player public.fleet_players%rowtype;
  v_enemy public.fleet_players%rowtype;
  v_code text;
  v_fleet jsonb;
  v_ship jsonb;
  v_size integer;
  v_cells text[];
  v_key text;
  v_row integer;
  v_col integer;
  v_min integer;
  v_max integer;
  v_unique integer;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
  v_hit_cell text;
  v_recon_row integer;
  v_recon_col integer;
  v_target_count integer;
  v_target jsonb;
  v_all_won boolean := false;
begin
  if p_action = 'create' then
    if coalesce(p_nation, '') not in ('usa', 'russia') then raise exception 'Pick a navy first.' using errcode = '22023'; end if;
    loop
      v_code := upper(substr(encode(extensions.gen_random_bytes(8), 'hex'), 1, 10));
      begin
        insert into public.fleet_games (room_code, host_id) values (v_code, p_user_id) returning * into v_game;
        exit;
      exception when unique_violation then
        null;
      end;
    end loop;
    insert into public.fleet_players (game_id, user_id, nation) values (v_game.id, p_user_id, p_nation);
    return jsonb_build_object('state', public.fleet_game_state(v_game.id, p_user_id));
  end if;

  if p_action = 'join' then
    if coalesce(p_nation, '') not in ('usa', 'russia') then raise exception 'Pick a navy first.' using errcode = '22023'; end if;
    select * into v_game from public.fleet_games where room_code = upper(trim(p_code)) for update;
    if not found then raise exception 'Room code not found.' using errcode = 'P0002'; end if;
    if v_game.host_id = p_user_id then raise exception 'You are already the captain here.' using errcode = '22023'; end if;
    if v_game.guest_id is not null or v_game.status not in ('lobby', 'placement') then raise exception 'That room is already occupied.' using errcode = '55000'; end if;
    update public.fleet_games set guest_id = p_user_id, status = 'placement', updated_at = now() where id = v_game.id returning * into v_game;
    insert into public.fleet_players (game_id, user_id, nation) values (v_game.id, p_user_id, p_nation);
    return jsonb_build_object('state', public.fleet_game_state(v_game.id, p_user_id));
  end if;

  if p_action not in ('state', 'place_fleet', 'shot', 'airstrike', 'torpedo', 'recon') then
    raise exception 'Unknown move.' using errcode = '22023';
  end if;

  select * into v_game from public.fleet_games where id = p_game_id for update;
  if not found or p_user_id not in (v_game.host_id, v_game.guest_id) then
    raise exception 'That room is not yours (or does not exist).' using errcode = '42501';
  end if;
  if p_action = 'state' then
    return jsonb_build_object('state', public.fleet_game_state(v_game.id, p_user_id));
  end if;

  select * into v_player from public.fleet_players where game_id = v_game.id and user_id = p_user_id for update;
  v_enemy_id := case when p_user_id = v_game.host_id then v_game.guest_id else v_game.host_id end;

  if p_action = 'place_fleet' then
    if v_game.status not in ('lobby', 'placement') then raise exception 'Fleet placement is over.' using errcode = '55000'; end if;
    if v_player.ready then raise exception 'Fleet already deployed. No take-backsies.' using errcode = '55000'; end if;
    -- GPT caught the null-array edge case; check the shape before asking for its length.
    if coalesce(jsonb_typeof(p_payload->'fleet'), '') <> 'array' then
      raise exception 'Fleet needs all five ships.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_payload->'fleet') <> 5 then
      raise exception 'Fleet needs all five ships.' using errcode = '22023';
    end if;

    v_fleet := '[]'::jsonb;
    v_cells := array[]::text[];
    for v_ship in select value from jsonb_array_elements(p_payload->'fleet')
    loop
      v_size := case v_ship->>'id'
        when 'carrier' then 5 when 'battleship' then 4 when 'cruiser' then 3
        when 'submarine' then 3 when 'destroyer' then 2 else null end;
      if v_size is null or coalesce(jsonb_typeof(v_ship->'cells'), '') <> 'array' then
        raise exception 'One of those ships is the wrong size.' using errcode = '22023';
      end if;
      if jsonb_array_length(v_ship->'cells') <> v_size then
        raise exception 'One of those ships is the wrong size.' using errcode = '22023';
      end if;
      if coalesce(v_ship->>'orientation', '') not in ('horizontal', 'vertical') then raise exception 'That ship is pointing into another dimension.' using errcode = '22023'; end if;

      v_min := 99;
      v_max := -1;
      v_unique := 0;
      for v_key in select jsonb_array_elements_text(v_ship->'cells')
      loop
        if v_key !~ '^[0-9],[0-9]$' then raise exception 'Bad ship coordinate.' using errcode = '22023'; end if;
        v_row := split_part(v_key, ',', 1)::integer;
        v_col := split_part(v_key, ',', 2)::integer;
        if v_row > 9 or v_col > 9 then raise exception 'Ship is off the board.' using errcode = '22023'; end if;
        if v_key = any(v_cells) then raise exception 'Ships cannot overlap.' using errcode = '22023'; end if;
        v_cells := array_append(v_cells, v_key);
        v_unique := v_unique + 1;
        if v_ship->>'orientation' = 'horizontal' then
          v_min := least(v_min, v_col); v_max := greatest(v_max, v_col);
        else
          v_min := least(v_min, v_row); v_max := greatest(v_max, v_row);
        end if;
      end loop;
      if v_max - v_min + 1 <> v_size then raise exception 'Ships go in a straight line, captain.' using errcode = '22023'; end if;
      if v_ship->>'orientation' = 'horizontal' and (select count(distinct split_part(coord, ',', 1)) from jsonb_array_elements_text(v_ship->'cells') as cells(coord)) <> 1 then
        raise exception 'That horizontal ship is doing a weird zigzag.' using errcode = '22023';
      end if;
      if v_ship->>'orientation' = 'vertical' and (select count(distinct split_part(coord, ',', 2)) from jsonb_array_elements_text(v_ship->'cells') as cells(coord)) <> 1 then
        raise exception 'That vertical ship is doing a weird zigzag.' using errcode = '22023';
      end if;
      v_fleet := v_fleet || jsonb_build_array(jsonb_build_object(
        'id', v_ship->>'id', 'size', v_size, 'orientation', v_ship->>'orientation',
        'cells', v_ship->'cells', 'hits', '[]'::jsonb
      ));
    end loop;

    if (select count(distinct ship->>'id') from jsonb_array_elements(v_fleet) as ships(ship)) <> 5 then
      raise exception 'Fleet has a duplicate ship.' using errcode = '22023';
    end if;
    update public.fleet_players set fleet = v_fleet, ready = true where game_id = v_game.id and user_id = p_user_id;
    if exists (select 1 from public.fleet_players where game_id = v_game.id and user_id <> p_user_id and ready) then
      update public.fleet_games set status = 'battle', turn_user_id = host_id, updated_at = now() where id = v_game.id returning * into v_game;
    else
      update public.fleet_games set status = 'placement', updated_at = now() where id = v_game.id returning * into v_game;
    end if;
    return jsonb_build_object('state', public.fleet_game_state(v_game.id, p_user_id));
  end if;

  if v_game.status <> 'battle' then raise exception 'The match has not started yet.' using errcode = '55000'; end if;
  if v_game.turn_user_id <> p_user_id then raise exception 'Not your turn, captain.' using errcode = '42501'; end if;
  select * into v_enemy from public.fleet_players where game_id = v_game.id and user_id = v_enemy_id for update;

  if p_action = 'shot' then
    v_row := (p_payload->>'row')::integer;
    v_col := (p_payload->>'col')::integer;
    v_result := public._fleet_apply_shot(v_game.id, p_user_id, v_enemy_id, v_row, v_col, 'shot');
    v_all_won := (v_result->>'won')::boolean;
    v_results := jsonb_build_array(v_result);
  elsif p_action = 'airstrike' then
    if v_player.airstrike_used then raise exception 'Air strike already spent.' using errcode = '55000'; end if;
    if not exists (select 1 from jsonb_array_elements(v_player.fleet) as ships(ship) where ship->>'id' = 'carrier' and jsonb_array_length(ship->'hits') < jsonb_array_length(ship->'cells')) then
      raise exception 'Carrier is out of commission.' using errcode = '55000';
    end if;
    if coalesce(jsonb_typeof(p_payload->'targets'), '') <> 'array' then
      raise exception 'Pick exactly three strike coordinates.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_payload->'targets') <> 3 then
      raise exception 'Pick exactly three strike coordinates.' using errcode = '22023';
    end if;
    if (select count(distinct (target->>'row') || ',' || (target->>'col')) from jsonb_array_elements(p_payload->'targets') as targets(target)) <> 3 then
      raise exception 'Strike targets need to be different.' using errcode = '22023';
    end if;
    update public.fleet_players set airstrike_used = true where game_id = v_game.id and user_id = p_user_id;
    for v_target in select value from jsonb_array_elements(p_payload->'targets')
    loop
      v_result := public._fleet_apply_shot(v_game.id, p_user_id, v_enemy_id, (v_target->>'row')::integer, (v_target->>'col')::integer, 'airstrike');
      v_results := v_results || jsonb_build_array(v_result);
      if (v_result->>'won')::boolean then v_all_won := true; exit; end if;
    end loop;
  elsif p_action = 'torpedo' then
    if v_player.torpedoes_used >= 2 then raise exception 'No torpedoes left. Tiny navy budget.' using errcode = '55000'; end if;
    if not exists (select 1 from jsonb_array_elements(v_player.fleet) as ships(ship) where ship->>'id' = 'submarine' and jsonb_array_length(ship->'hits') < jsonb_array_length(ship->'cells')) then
      raise exception 'Submarine is out of commission.' using errcode = '55000';
    end if;
    v_row := (p_payload->>'row')::integer;
    if v_row < 0 or v_row > 9 then raise exception 'That row is off the board.' using errcode = '22023'; end if;
    update public.fleet_players set torpedoes_used = torpedoes_used + 1 where game_id = v_game.id and user_id = p_user_id;
    v_hit_cell := null;
    for v_col in 0..9 loop
      v_key := v_row::text || ',' || v_col::text;
      if exists (select 1 from public.fleet_shots where game_id = v_game.id and attacker_id = p_user_id and shot_row = v_row and shot_col = v_col) then continue; end if;
      if exists (
        select 1 from public.fleet_players p
        cross join lateral jsonb_array_elements(p.fleet) as ships(ship)
        where p.game_id = v_game.id and p.user_id = v_enemy_id and ship->'cells' @> jsonb_build_array(v_key)
      ) then v_hit_cell := v_key; exit; end if;
    end loop;
    if v_hit_cell is null then
      for v_col in reverse 9..0 loop
        v_key := v_row::text || ',' || v_col::text;
        if not exists (select 1 from public.fleet_shots where game_id = v_game.id and attacker_id = p_user_id and shot_row = v_row and shot_col = v_col) then
          v_hit_cell := v_key; exit;
        end if;
      end loop;
    end if;
    if v_hit_cell is not null then
      v_row := split_part(v_hit_cell, ',', 1)::integer;
      v_col := split_part(v_hit_cell, ',', 2)::integer;
      v_result := public._fleet_apply_shot(v_game.id, p_user_id, v_enemy_id, v_row, v_col, 'torpedo');
      v_results := jsonb_build_array(v_result);
      v_all_won := (v_result->>'won')::boolean;
    else
      v_results := jsonb_build_array(jsonb_build_object('hit', false, 'wasted', true, 'kind', 'torpedo'));
    end if;
  elsif p_action = 'recon' then
    if v_player.recon_used then raise exception 'Recon already used.' using errcode = '55000'; end if;
    if not exists (select 1 from jsonb_array_elements(v_player.fleet) as ships(ship) where ship->>'id' = 'carrier' and jsonb_array_length(ship->'hits') < jsonb_array_length(ship->'cells')) then
      raise exception 'Carrier is out of commission.' using errcode = '55000';
    end if;
    v_row := least((p_payload->>'row')::integer, 8);
    v_col := least((p_payload->>'col')::integer, 8);
    if v_row < 0 or v_col < 0 then raise exception 'That scan is off the board.' using errcode = '22023'; end if;
    v_hit_cell := null;
    for v_target in select ship from jsonb_array_elements(v_enemy.fleet) as ships(ship)
    loop
      if v_target->>'id' <> 'submarine' or jsonb_array_length(v_target->'hits') >= jsonb_array_length(v_target->'cells') then continue; end if;
      for v_key in select jsonb_array_elements_text(v_target->'cells')
      loop
        if v_key = any(array[ v_row::text||','||v_col::text, v_row::text||','||(v_col+1)::text, (v_row+1)::text||','||v_col::text, (v_row+1)::text||','||(v_col+1)::text ]) then
          v_hit_cell := v_key; exit;
        end if;
      end loop;
      if v_hit_cell is not null then exit; end if;
    end loop;
    update public.fleet_players set recon_used = true,
      recon_origin_row = v_row,
      recon_origin_col = v_col,
      recon_contact_row = case when v_hit_cell is null then null else split_part(v_hit_cell, ',', 1)::smallint end,
      recon_contact_col = case when v_hit_cell is null then null else split_part(v_hit_cell, ',', 2)::smallint end
    where game_id = v_game.id and user_id = p_user_id;
    v_results := jsonb_build_array(jsonb_build_object('found', v_hit_cell is not null, 'row', case when v_hit_cell is null then null else split_part(v_hit_cell, ',', 1)::integer end, 'col', case when v_hit_cell is null then null else split_part(v_hit_cell, ',', 2)::integer end));
  end if;

  if v_all_won then
    update public.fleet_games set status = 'finished', winner_id = p_user_id, turn_user_id = null, updated_at = now() where id = v_game.id returning * into v_game;
  else
    update public.fleet_games set turn_user_id = v_enemy_id, updated_at = now() where id = v_game.id returning * into v_game;
  end if;

  return jsonb_build_object('state', public.fleet_game_state(v_game.id, p_user_id), 'results', v_results);
end;
$$;

revoke all on function public._fleet_apply_shot(uuid, uuid, uuid, integer, integer, text) from public, anon, authenticated;
revoke all on function public.fleet_game_state(uuid, uuid) from public, anon, authenticated;
revoke all on function public.fleet_game_action(text, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public._fleet_apply_shot(uuid, uuid, uuid, integer, integer, text) to service_role;
grant execute on function public.fleet_game_state(uuid, uuid) to service_role;
grant execute on function public.fleet_game_action(text, uuid, uuid, text, text, jsonb) to service_role;
