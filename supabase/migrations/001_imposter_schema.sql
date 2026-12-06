-- Ai là gián điệp? — schema + RPC
-- Mọi bảng đều bật RLS và KHÔNG có policy: client không đọc/ghi trực tiếp được.
-- Toàn bộ thao tác đi qua các hàm SECURITY DEFINER bên dưới, mỗi hàm tự kiểm tra
-- (mã phòng, id người chơi, token bí mật) nên vai trò và từ khoá không bao giờ lộ ra client.

create table if not exists public.imp_rooms (
  code          text primary key,
  phase         text not null default 'lobby' check (phase in ('lobby', 'playing', 'ended')),
  spies         int  not null default 1,
  whites        int  not null default 0,
  lang          text not null default 'vi' check (lang in ('vi', 'en')),
  category      text not null default 'all',
  host_plays    boolean not null default true,
  white_guess   boolean not null default true,
  word_source   text not null default 'random' check (word_source in ('random', 'custom')),
  custom_a      text,
  custom_b      text,
  word_civ      text,
  word_spy      text,
  winner        text check (winner in ('civilians', 'infiltrators', 'white', 'none')),
  pending_guess uuid,
  last_out      uuid,  -- người bị lật bài cuối cùng: nói đầu ở ván sau
  game_no       int not null default 0,
  events        jsonb not null default '[]'::jsonb,
  used_words    int[] not null default '{}',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
alter table public.imp_rooms add column if not exists last_out uuid;

create table if not exists public.imp_players (
  id        uuid primary key default gen_random_uuid(),
  room_code text not null references public.imp_rooms (code) on delete cascade,
  token     uuid not null default gen_random_uuid(),
  name      text not null,
  is_host   boolean not null default false,
  role      text check (role in ('civilian', 'spy', 'white')),
  alive     boolean not null default true,
  revealed  boolean not null default false,
  seat      int,
  joined_at timestamptz not null default now(),
  last_seen timestamptz not null default now()
);

create unique index if not exists imp_players_room_name_idx on public.imp_players (room_code, lower(name));
create index if not exists imp_players_room_idx on public.imp_players (room_code);

create table if not exists public.imp_words (
  id       serial primary key,
  lang     text not null check (lang in ('vi', 'en')),
  category text not null,
  a        text not null,
  b        text not null
);

alter table public.imp_rooms   enable row level security;
alter table public.imp_players enable row level security;
alter table public.imp_words   enable row level security;

revoke all on public.imp_rooms, public.imp_players, public.imp_words from anon, authenticated;

-- ───────────────────────── helpers (nội bộ) ─────────────────────────

create or replace function public.imp_norm(t text) returns text
language sql immutable set search_path = '' as $$
  select lower(btrim(regexp_replace(normalize(coalesce(t, ''), NFC), '\s+', ' ', 'g')))
$$;

create or replace function public.imp_strip(t text) returns text
language sql immutable set search_path = '' as $$
  select translate(public.imp_norm(t),
    'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ',
    'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd')
$$;

create or replace function public.imp_clean_name(t text) returns text
language sql immutable set search_path = '' as $$
  select left(btrim(regexp_replace(coalesce(t, ''), '\s+', ' ', 'g')), 20)
$$;

create or replace function public.imp_auth(p_code text, p_pid uuid, p_token uuid)
returns public.imp_players
language plpgsql security definer set search_path = '' as $$
declare
  v public.imp_players;
begin
  select * into v from public.imp_players
   where id = p_pid and room_code = upper(btrim(p_code)) and token = p_token;
  if not found then
    if not exists (select 1 from public.imp_rooms where code = upper(btrim(p_code))) then
      raise exception 'ROOM_NOT_FOUND';
    end if;
    raise exception 'NOT_IN_ROOM';
  end if;
  return v;
end $$;

create or replace function public.imp_auth_host(p_code text, p_pid uuid, p_token uuid)
returns public.imp_players
language plpgsql security definer set search_path = '' as $$
declare
  v public.imp_players;
begin
  v := public.imp_auth(p_code, p_pid, p_token);
  if not v.is_host then raise exception 'HOST_ONLY'; end if;
  return v;
end $$;

-- Dân thường thắng khi loại hết gián điệp + mũ trắng.
-- Phe gián điệp thắng khi số dân thường còn lại ít hơn hoặc bằng số gián điệp còn lại.
create or replace function public.imp_check_win(p_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_civ int;
  v_spy int;
  v_white int;
  v_winner text;
begin
  select count(*) filter (where role = 'civilian' and alive),
         count(*) filter (where role = 'spy' and alive),
         count(*) filter (where role = 'white' and alive)
    into v_civ, v_spy, v_white
    from public.imp_players where room_code = p_code;

  if v_spy = 0 and v_white = 0 then v_winner := 'civilians';
  elsif v_civ <= v_spy then v_winner := 'infiltrators';
  end if;

  if v_winner is not null then
    update public.imp_rooms
       set phase = 'ended', winner = v_winner, pending_guess = null, updated_at = now()
     where code = p_code;
  end if;
end $$;

-- ───────────────────────── RPC công khai ─────────────────────────

create or replace function public.imp_create_room(p_name text) returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := public.imp_clean_name(p_name);
  v_code text;
  v_p public.imp_players;
begin
  if v_name = '' then raise exception 'NAME_REQUIRED'; end if;

  -- dọn phòng bỏ hoang
  delete from public.imp_rooms r
   where r.created_at < now() - interval '2 hours'
     and not exists (select 1 from public.imp_players p
                      where p.room_code = r.code and p.last_seen > now() - interval '6 hours');

  loop
    select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ', 1 + floor(random() * 24)::int, 1), '')
      into v_code from generate_series(1, 5);
    begin
      insert into public.imp_rooms (code) values (v_code);
      exit;
    exception when unique_violation then
      null;
    end;
  end loop;

  insert into public.imp_players (room_code, name, is_host)
  values (v_code, v_name, true) returning * into v_p;

  return json_build_object('code', v_code, 'player_id', v_p.id, 'token', v_p.token);
end $$;

create or replace function public.imp_join_room(p_code text, p_name text) returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_name text := public.imp_clean_name(p_name);
  r public.imp_rooms;
  v_p public.imp_players;
begin
  if v_name = '' then raise exception 'NAME_REQUIRED'; end if;
  select * into r from public.imp_rooms where code = v_code for update;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  if r.phase <> 'lobby' then raise exception 'GAME_STARTED'; end if;
  if (select count(*) from public.imp_players where room_code = v_code) >= 30 then
    raise exception 'ROOM_FULL';
  end if;
  if exists (select 1 from public.imp_players where room_code = v_code and lower(name) = lower(v_name)) then
    raise exception 'NAME_TAKEN';
  end if;

  insert into public.imp_players (room_code, name) values (v_code, v_name) returning * into v_p;
  return json_build_object('code', v_code, 'player_id', v_p.id, 'token', v_p.token);
end $$;

-- Trạng thái phòng, đã lọc theo người hỏi.
create or replace function public.imp_state(p_code text, p_pid uuid, p_token uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
  v_players json;
  v_secret json;
  v_host_watch boolean;
begin
  me := public.imp_auth(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code;

  update public.imp_players set last_seen = now()
   where id = me.id and last_seen < now() - interval '4 seconds';

  select coalesce(json_agg(json_build_object(
           'id', p.id,
           'name', p.name,
           'is_host', p.is_host,
           'in_game', p.role is not null,
           'alive', p.alive,
           'seat', p.seat,
           'role', case when p.revealed or r.phase = 'ended' then p.role end,
           'online', p.id = me.id or p.last_seen > now() - interval '10 seconds'
         ) order by p.seat nulls last, p.joined_at, p.id), '[]'::json)
    into v_players
    from public.imp_players p where p.room_code = r.code;

  -- Quản trò không tham gia chơi được xem toàn bộ bí mật.
  v_host_watch := me.is_host and me.role is null and r.phase = 'playing';
  if v_host_watch then
    select json_build_object(
             'word_civ', r.word_civ,
             'word_spy', r.word_spy,
             'roles', coalesce((select json_object_agg(p.id, p.role)
                                  from public.imp_players p
                                 where p.room_code = r.code and p.role is not null), '{}'::json))
      into v_secret;
  end if;

  return json_build_object(
    'room', json_build_object(
      'code', r.code,
      'phase', r.phase,
      'spies', r.spies,
      'whites', r.whites,
      'lang', r.lang,
      'category', r.category,
      'host_plays', r.host_plays,
      'white_guess', r.white_guess,
      'word_source', r.word_source,
      'game_no', r.game_no,
      'winner', r.winner,
      'pending_guess', r.pending_guess
    ),
    'players', v_players,
    'me', json_build_object(
      'id', me.id,
      'name', me.name,
      'is_host', me.is_host,
      'in_game', me.role is not null,
      'alive', me.alive,
      'is_white', coalesce(me.role = 'white', false),
      'role', case when me.revealed or r.phase = 'ended' or me.role = 'white' then me.role end,
      'word', case when r.phase = 'lobby' then null
                   when me.role = 'civilian' then r.word_civ
                   when me.role = 'spy' then r.word_spy end
    ),
    'events', r.events,
    'reveal', case when r.phase = 'ended'
                   then json_build_object('word_civ', r.word_civ, 'word_spy', r.word_spy) end,
    'secret', v_secret,
    'custom', case when me.is_host and r.phase = 'lobby' and not r.host_plays
                   then json_build_object('a', coalesce(r.custom_a, ''), 'b', coalesce(r.custom_b, '')) end
  );
end $$;

create or replace function public.imp_update_settings(p_code text, p_pid uuid, p_token uuid, p_settings jsonb)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
  s jsonb := coalesce(p_settings, '{}'::jsonb);
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;

  update public.imp_rooms set
    spies       = case when s ? 'spies'  then greatest(0, least(10, (s->>'spies')::int))  else spies end,
    whites      = case when s ? 'whites' then greatest(0, least(10, (s->>'whites')::int)) else whites end,
    lang        = case when s->>'lang' in ('vi', 'en') then s->>'lang' else lang end,
    category    = case when s->>'category' in ('all', 'food', 'animal', 'object', 'place', 'job', 'fun')
                       then s->>'category' else category end,
    host_plays  = case when s ? 'host_plays'  then (s->>'host_plays')::boolean  else host_plays end,
    white_guess = case when s ? 'white_guess' then (s->>'white_guess')::boolean else white_guess end,
    word_source = case when s->>'word_source' in ('random', 'custom') then s->>'word_source' else word_source end,
    custom_a    = case when s ? 'custom_a' then left(btrim(s->>'custom_a'), 40) else custom_a end,
    custom_b    = case when s ? 'custom_b' then left(btrim(s->>'custom_b'), 40) else custom_b end,
    updated_at  = now()
  where code = r.code;

  -- Chủ phòng cùng chơi thì không được tự nhập từ (sẽ biết trước đáp án).
  update public.imp_rooms set word_source = 'random', custom_a = null, custom_b = null
   where code = r.code and host_plays;
end $$;

create or replace function public.imp_kick(p_code text, p_pid uuid, p_token uuid, p_target uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;
  delete from public.imp_players where id = p_target and room_code = r.code and not is_host;
end $$;

-- Người chơi tự rời phòng (chỉ ở phòng chờ). Chủ phòng rời = đóng phòng.
create or replace function public.imp_leave(p_code text, p_pid uuid, p_token uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
begin
  me := public.imp_auth(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if me.is_host then
    delete from public.imp_rooms where code = r.code;
    return;
  end if;
  if r.phase <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;
  delete from public.imp_players where id = me.id;
end $$;

create or replace function public.imp_start(p_code text, p_pid uuid, p_token uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
  v_n int;
  v_civ int;
  v_a text;
  v_b text;
  v_word_id int;
  v_first uuid;
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'lobby' then raise exception 'NOT_IN_LOBBY'; end if;

  select count(*) into v_n from public.imp_players
   where room_code = r.code and (not is_host or r.host_plays);
  v_civ := v_n - r.spies - r.whites;

  if v_n < 3 then raise exception 'NOT_ENOUGH_PLAYERS'; end if;
  if r.spies + r.whites < 1 or v_civ < 2 or v_civ <= r.spies or v_civ < r.spies + r.whites then
    raise exception 'BAD_ROLE_COUNTS';
  end if;

  -- chọn cặp từ
  if r.word_source = 'custom' and not r.host_plays then
    v_a := btrim(coalesce(r.custom_a, ''));
    v_b := btrim(coalesce(r.custom_b, ''));
    if v_a = '' or v_b = '' or public.imp_norm(v_a) = public.imp_norm(v_b) then
      raise exception 'CUSTOM_WORDS_REQUIRED';
    end if;
  else
    select w.id, w.a, w.b into v_word_id, v_a, v_b from public.imp_words w
     where w.lang = r.lang and (r.category = 'all' or w.category = r.category)
       and w.id <> all (r.used_words)
     order by random() limit 1;
    if not found then
      -- hết từ chưa dùng: cho phép lặp lại
      select w.id, w.a, w.b into v_word_id, v_a, v_b from public.imp_words w
       where w.lang = r.lang and (r.category = 'all' or w.category = r.category)
       order by random() limit 1;
      if not found then raise exception 'NO_WORDS'; end if;
      r.used_words := '{}';
    end if;
    r.used_words := r.used_words || v_word_id;
  end if;

  if random() < 0.5 then
    select v_b, v_a into v_a, v_b;
  end if;

  -- chia vai ngẫu nhiên
  update public.imp_players set role = null, alive = true, revealed = false, seat = null
   where room_code = r.code;

  with shuffled as (
    select id, row_number() over (order by random()) as rn
      from public.imp_players
     where room_code = r.code and (not is_host or r.host_plays)
  )
  update public.imp_players p
     set role = case when s.rn <= r.spies then 'spy'
                     when s.rn <= r.spies + r.whites then 'white'
                     else 'civilian' end
    from shuffled s where p.id = s.id;

  -- người nói đầu: người bị lật bài cuối cùng ở ván trước (nếu còn chơi);
  -- không thì chọn ngẫu nhiên. Mũ trắng không bao giờ nói đầu.
  select id into v_first from public.imp_players
   where room_code = r.code and role in ('civilian', 'spy') and id = r.last_out;
  if v_first is null then
    select id into v_first from public.imp_players
     where room_code = r.code and role in ('civilian', 'spy')
     order by random() limit 1;
  end if;

  with ordered as (
    select id, row_number() over (order by (id = v_first) desc, random()) as rn
      from public.imp_players where room_code = r.code and role is not null
  )
  update public.imp_players p set seat = o.rn from ordered o where p.id = o.id;

  update public.imp_rooms set
    phase = 'playing', word_civ = v_a, word_spy = v_b, winner = null, pending_guess = null, last_out = null,
    events = '[]'::jsonb, game_no = game_no + 1, used_words = r.used_words, updated_at = now()
  where code = r.code;
end $$;

-- Chủ phòng lật bài một người: chỉ lộ VAI TRÒ, không lộ từ.
create or replace function public.imp_eliminate(p_code text, p_pid uuid, p_token uuid, p_target uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
  t public.imp_players;
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'playing' then raise exception 'NOT_PLAYING'; end if;
  if r.pending_guess is not null then raise exception 'PENDING_GUESS'; end if;

  select * into t from public.imp_players
   where id = p_target and room_code = r.code and role is not null and alive;
  if not found then raise exception 'BAD_TARGET'; end if;

  update public.imp_players set alive = false, revealed = true where id = t.id;

  update public.imp_rooms set
    events = events || jsonb_build_object(
      'seq', jsonb_array_length(events) + 1, 'type', 'elim',
      'player_id', t.id, 'name', t.name, 'role', t.role),
    pending_guess = case when t.role = 'white' and white_guess then t.id end,
    last_out = t.id,
    updated_at = now()
  where code = r.code;

  if not (t.role = 'white' and r.white_guess) then
    perform public.imp_check_win(r.code);
  end if;
end $$;

-- Mũ trắng chỉ được đoán sau khi bị loại, một lần, phải đoán đúng cả hai từ (không cần đúng thứ tự).
-- Đoán sai thì không công bố hai từ đã đoán, để không lộ từ nào cho phe còn lại.
create or replace function public.imp_word_match(p_guess text, p_word text) returns boolean
language sql immutable set search_path = '' as $$
  -- gõ không dấu vẫn được tính nếu khớp sau khi bỏ dấu
  select public.imp_norm(p_guess) = public.imp_norm(p_word)
      or (public.imp_norm(p_guess) = public.imp_strip(p_guess)
          and public.imp_strip(p_guess) = public.imp_strip(p_word))
$$;

drop function if exists public.imp_guess(text, uuid, uuid, text);
create or replace function public.imp_guess(p_code text, p_pid uuid, p_token uuid, p_guess_a text, p_guess_b text)
returns json
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
  v_a text := left(btrim(coalesce(p_guess_a, '')), 40);
  v_b text := left(btrim(coalesce(p_guess_b, '')), 40);
  v_ok boolean;
begin
  me := public.imp_auth(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'playing' or r.pending_guess is distinct from me.id then
    raise exception 'NOT_YOUR_GUESS';
  end if;
  if v_a = '' or v_b = '' then raise exception 'GUESS_REQUIRED'; end if;

  v_ok := (public.imp_word_match(v_a, r.word_civ) and public.imp_word_match(v_b, r.word_spy))
       or (public.imp_word_match(v_a, r.word_spy) and public.imp_word_match(v_b, r.word_civ));

  update public.imp_rooms set
    events = events || jsonb_build_object(
      'seq', jsonb_array_length(events) + 1, 'type', 'guess',
      'player_id', me.id, 'name', me.name, 'guessed', true, 'correct', v_ok,
      'guess', case when v_ok then jsonb_build_array(v_a, v_b) end),
    pending_guess = null,
    updated_at = now()
  where code = r.code;

  if v_ok then
    update public.imp_rooms set phase = 'ended', winner = 'white' where code = r.code;
  else
    perform public.imp_check_win(r.code);
  end if;
  return json_build_object('correct', v_ok);
end $$;

-- Chủ phòng bỏ qua lượt đoán (tính là đoán sai).
create or replace function public.imp_skip_guess(p_code text, p_pid uuid, p_token uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
  t public.imp_players;
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'playing' or r.pending_guess is null then raise exception 'NO_PENDING_GUESS'; end if;
  select * into t from public.imp_players where id = r.pending_guess;

  update public.imp_rooms set
    events = events || jsonb_build_object(
      'seq', jsonb_array_length(events) + 1, 'type', 'guess',
      'player_id', t.id, 'name', t.name, 'guessed', false, 'guess', null, 'correct', false),
    pending_guess = null,
    updated_at = now()
  where code = r.code;

  perform public.imp_check_win(r.code);
end $$;

-- Chủ phòng kết thúc ván sớm: lật toàn bộ, không tính thắng thua.
create or replace function public.imp_end_game(p_code text, p_pid uuid, p_token uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase <> 'playing' then raise exception 'NOT_PLAYING'; end if;
  update public.imp_rooms set phase = 'ended', winner = 'none', pending_guess = null, updated_at = now()
   where code = r.code;
end $$;

-- Quay về phòng chờ để chơi ván mới (giữ nguyên người chơi + cài đặt).
create or replace function public.imp_new_game(p_code text, p_pid uuid, p_token uuid)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  me public.imp_players;
  r public.imp_rooms;
begin
  me := public.imp_auth_host(p_code, p_pid, p_token);
  select * into r from public.imp_rooms where code = me.room_code for update;
  if r.phase = 'lobby' then return; end if;

  update public.imp_players set role = null, alive = true, revealed = false, seat = null
   where room_code = r.code;
  update public.imp_rooms set
    phase = 'lobby', word_civ = null, word_spy = null, winner = null, pending_guess = null,
    events = '[]'::jsonb, updated_at = now()
  where code = r.code;
end $$;

-- ───────────────────────── phân quyền ─────────────────────────
-- Thu hồi mọi quyền mặc định, chỉ mở các RPC công khai cho anon/authenticated.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname like 'imp\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('imp_create_room', 'imp_join_room', 'imp_state', 'imp_update_settings',
                     'imp_kick', 'imp_leave', 'imp_start', 'imp_eliminate', 'imp_guess',
                     'imp_skip_guess', 'imp_end_game', 'imp_new_game') then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
  end loop;
end $$;
